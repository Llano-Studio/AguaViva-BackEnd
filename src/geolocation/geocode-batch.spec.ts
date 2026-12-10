import { PrismaClient } from '@prisma/client';
import {
  GeocodeCandidate,
  buildQuery,
  resolveShortLink,
  runGeocodeBatch,
  toCsv,
} from './geocode-batch';
import { readServiceArea } from './geo.rules';
import { GeocodeResult } from './google-geocoder';

const area = readServiceArea(undefined);

function setup(results: GeocodeResult[] = []) {
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const prisma = { person: { updateMany } } as unknown as PrismaClient;
  const geocode = jest.fn<Promise<GeocodeResult>, [string]>();
  results.forEach((r) => geocode.mockResolvedValueOnce(r));
  return { prisma, updateMany, geocoder: { geocode } };
}

const candidate = (
  overrides: Partial<GeocodeCandidate> = {},
): GeocodeCandidate => ({
  person_id: 10,
  address: 'Av. Sarmiento 1234',
  locality: 'Resistencia',
  province: 'Chaco',
  ...overrides,
});
const opts = { apply: true, includeApproximate: false, delayMs: 0 };

describe('runGeocodeBatch', () => {
  it('arma la consulta con dirección, localidad, provincia y país', () => {
    expect(buildQuery(candidate())).toBe(
      'Av. Sarmiento 1234, Resistencia, Chaco, Argentina',
    );
  });

  it('usa el link de Google Maps del cliente antes que geocodificar', async () => {
    const { prisma, updateMany, geocoder } = setup();
    const { rows } = await runGeocodeBatch(
      prisma,
      geocoder,
      area,
      [
        candidate({
          location_text: 'https://www.google.com/maps/@-27.4512,-58.9867,18z',
        }),
      ],
      opts,
    );
    expect(geocoder.geocode).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({
      outcome: 'SAVED',
      source: 'MAPS_LINK',
      precision: 'EXACT',
    });
    const [saved] = updateMany.mock.calls[0] as [Record<string, unknown>];
    expect(saved).toMatchObject({
      where: {
        person_id: 10,
        OR: [{ geo_source: null }, { geo_source: 'GOOGLE_GEOCODING' }],
      },
      data: {
        lat: -27.4512,
        lng: -58.9867,
        geo_source: 'MAPS_LINK',
        geo_precision: 'EXACT',
      },
    });
  });

  it('resuelve un link corto y saca el punto de la URL final', async () => {
    const { prisma, geocoder } = setup();
    const resolveLink = jest
      .fn<Promise<string | null>, [string]>()
      .mockResolvedValue(
        'https://www.google.com/maps/place/X/data=!3d-27.45!4d-58.97',
      );
    const { rows } = await runGeocodeBatch(
      prisma,
      geocoder,
      area,
      [
        candidate({
          location_text: 'ubicación: https://maps.app.goo.gl/AbC123',
        }),
      ],
      opts,
      { resolveLink },
    );
    expect(resolveLink).toHaveBeenCalledWith('https://maps.app.goo.gl/AbC123');
    expect(rows[0]).toMatchObject({
      outcome: 'SAVED',
      lat: -27.45,
      lng: -58.97,
    });
  });

  it('un link fuera de la zona no se usa: se intenta por dirección en una sola fila', async () => {
    const { prisma, geocoder } = setup([
      { status: 'OK', point: { lat: -27.45, lng: -58.98 }, precision: 'EXACT' },
    ]);
    const { rows } = await runGeocodeBatch(
      prisma,
      geocoder,
      area,
      [
        candidate({
          location_text: 'https://www.google.com/maps/@-34.60,-58.38,17z',
        }),
      ],
      opts,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      outcome: 'SAVED',
      source: 'GOOGLE_GEOCODING',
    });
    expect(rows[0].detail).toContain('link de Maps fuera de la zona');
  });

  it('sin localidad el resultado queda aproximado y no se guarda', async () => {
    const { prisma, updateMany, geocoder } = setup([
      { status: 'OK', point: { lat: -27.45, lng: -58.98 }, precision: 'EXACT' },
    ]);
    const { rows } = await runGeocodeBatch(
      prisma,
      geocoder,
      area,
      [candidate({ locality: null, province: null })],
      opts,
    );
    expect(rows[0]).toMatchObject({
      outcome: 'APPROXIMATE_SKIPPED',
      precision: 'APPROXIMATE',
    });
    expect(rows[0].detail).toContain('sin localidad');
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('una esquina se ubica en el cruce y se guarda interpolada', async () => {
    const { prisma, updateMany, geocoder } = setup();
    const geocodeIntersection = jest
      .fn<Promise<GeocodeResult>, [string, string, string]>()
      .mockResolvedValue({
        status: 'OK',
        point: { lat: -27.46, lng: -58.99 },
        precision: 'INTERPOLATED',
        formatted_address: 'Salta & Bahía Blanca',
      });
    const { rows } = await runGeocodeBatch(
      prisma,
      { ...geocoder, geocodeIntersection },
      area,
      [candidate({ address: 'Salta y Bahía Blanca' })],
      opts,
    );
    expect(geocodeIntersection).toHaveBeenCalledWith(
      'Salta',
      'Bahía Blanca',
      'Resistencia, Chaco, Argentina',
    );
    expect(geocoder.geocode).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({
      outcome: 'SAVED',
      precision: 'INTERPOLATED',
      detail: 'esquina',
    });
    const [saved] = updateMany.mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    expect(saved.data).toMatchObject({
      geo_source: 'GOOGLE_GEOCODING',
      geo_precision: 'INTERPOLATED',
    });
  });

  it('entre calles usa el medio de la cuadra', async () => {
    const { prisma, geocoder } = setup();
    const geocodeIntersection = jest
      .fn<Promise<GeocodeResult>, [string, string, string]>()
      .mockResolvedValueOnce({
        status: 'OK',
        point: { lat: -27.46, lng: -58.99 },
        precision: 'INTERPOLATED',
      })
      .mockResolvedValueOnce({
        status: 'OK',
        point: { lat: -27.47, lng: -58.98 },
        precision: 'INTERPOLATED',
      });
    const { rows } = await runGeocodeBatch(
      prisma,
      { ...geocoder, geocodeIntersection },
      area,
      [candidate({ address: 'Salta e/ Junín y French' })],
      opts,
    );
    expect(rows[0]).toMatchObject({ outcome: 'SAVED', detail: 'entre calles' });
    expect(rows[0].lat).toBeCloseTo(-27.465, 6);
    expect(rows[0].lng).toBeCloseTo(-58.985, 6);
  });

  it('si no encuentra el cruce sigue por la dirección; sin localidad no busca cruces', async () => {
    const a = setup([
      {
        status: 'OK',
        point: { lat: -27.45, lng: -58.98 },
        precision: 'APPROXIMATE',
      },
    ]);
    const notFound = jest
      .fn<Promise<GeocodeResult>, [string, string, string]>()
      .mockResolvedValue({ status: 'NOT_FOUND' });
    const r1 = await runGeocodeBatch(
      a.prisma,
      { ...a.geocoder, geocodeIntersection: notFound },
      area,
      [candidate({ address: 'Salta y Bahía Blanca' })],
      opts,
    );
    expect(a.geocoder.geocode).toHaveBeenCalled();
    expect(r1.rows[0].outcome).toBe('APPROXIMATE_SKIPPED');

    const b = setup([
      {
        status: 'OK',
        point: { lat: -27.45, lng: -58.98 },
        precision: 'APPROXIMATE',
      },
    ]);
    const never = jest.fn<Promise<GeocodeResult>, [string, string, string]>();
    await runGeocodeBatch(
      b.prisma,
      { ...b.geocoder, geocodeIntersection: never },
      area,
      [
        candidate({
          address: 'Salta y Bahía Blanca',
          locality: null,
          province: null,
        }),
      ],
      opts,
    );
    expect(never).not.toHaveBeenCalled();
  });

  it('con la opción, guarda como aproximado el centro de la misma calle', async () => {
    const sameStreet: GeocodeResult = {
      status: 'OK',
      point: { lat: -27.45, lng: -58.98 },
      precision: 'APPROXIMATE',
      street_match: true,
    };
    const a = setup([sameStreet]);
    const { rows } = await runGeocodeBatch(
      a.prisma,
      a.geocoder,
      area,
      [candidate()],
      { ...opts, includeApproximateSameStreet: true },
    );
    expect(rows[0]).toMatchObject({
      outcome: 'SAVED',
      precision: 'APPROXIMATE',
    });
    expect(rows[0].detail).toContain('centro de la calle');
    const [saved] = a.updateMany.mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    expect(saved.data).toMatchObject({ geo_precision: 'APPROXIMATE' });
  });

  it('nunca guarda una calle distinta ni un cliente sin localidad', async () => {
    const otherStreet = setup([
      {
        status: 'OK',
        point: { lat: -27.45, lng: -58.98 },
        precision: 'APPROXIMATE',
        street_match: false,
      },
    ]);
    const r1 = await runGeocodeBatch(
      otherStreet.prisma,
      otherStreet.geocoder,
      area,
      [candidate()],
      { ...opts, includeApproximateSameStreet: true },
    );
    expect(r1.rows[0].outcome).toBe('APPROXIMATE_SKIPPED');

    const noLocality = setup([
      {
        status: 'OK',
        point: { lat: -27.45, lng: -58.98 },
        precision: 'EXACT',
        street_match: true,
      },
    ]);
    const r2 = await runGeocodeBatch(
      noLocality.prisma,
      noLocality.geocoder,
      area,
      [candidate({ locality: null, province: null })],
      { ...opts, includeApproximateSameStreet: true },
    );
    expect(r2.rows[0].outcome).toBe('APPROXIMATE_SKIPPED');
    expect(noLocality.updateMany).not.toHaveBeenCalled();
  });

  it('en modo prueba no guarda nada', async () => {
    const { prisma, updateMany, geocoder } = setup([
      { status: 'OK', point: { lat: -27.45, lng: -58.98 }, precision: 'EXACT' },
    ]);
    const { rows } = await runGeocodeBatch(
      prisma,
      geocoder,
      area,
      [candidate()],
      { ...opts, apply: false },
    );
    expect(rows[0].outcome).toBe('FOUND_NOT_SAVED');
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('no guarda los aproximados salvo que se pida', async () => {
    const approx: GeocodeResult = {
      status: 'OK',
      point: { lat: -27.45, lng: -58.98 },
      precision: 'APPROXIMATE',
    };
    const a = setup([approx]);
    expect(
      (await runGeocodeBatch(a.prisma, a.geocoder, area, [candidate()], opts))
        .rows[0].outcome,
    ).toBe('APPROXIMATE_SKIPPED');
    const b = setup([approx]);
    expect(
      (
        await runGeocodeBatch(b.prisma, b.geocoder, area, [candidate()], {
          ...opts,
          includeApproximate: true,
        })
      ).rows[0].outcome,
    ).toBe('SAVED');
  });

  it('si el cliente ya tiene un punto mejor, no lo pisa', async () => {
    const { prisma, updateMany, geocoder } = setup([
      { status: 'OK', point: { lat: -27.45, lng: -58.98 }, precision: 'EXACT' },
    ]);
    updateMany.mockResolvedValue({ count: 0 });
    const { rows } = await runGeocodeBatch(
      prisma,
      geocoder,
      area,
      [candidate()],
      opts,
    );
    expect(rows[0].outcome).toBe('ALREADY_LOCATED');
  });

  it('sin dirección no consulta a Google', async () => {
    const { prisma, geocoder } = setup();
    const { rows } = await runGeocodeBatch(
      prisma,
      geocoder,
      area,
      [candidate({ address: '  ' })],
      opts,
    );
    expect(rows[0].outcome).toBe('NO_ADDRESS');
    expect(geocoder.geocode).not.toHaveBeenCalled();
  });

  it('corta todo si Google rechaza la key o se agota la cuota', async () => {
    const { prisma, geocoder } = setup([
      { status: 'OK', point: { lat: -27.45, lng: -58.98 }, precision: 'EXACT' },
      { status: 'DENIED', detail: 'API key not authorized' },
    ]);
    const { rows, aborted } = await runGeocodeBatch(
      prisma,
      geocoder,
      area,
      [
        candidate({ person_id: 1 }),
        candidate({ person_id: 2 }),
        candidate({ person_id: 3 }),
      ],
      opts,
    );
    expect(rows).toHaveLength(1);
    expect(aborted).toContain('DENIED');
    expect(geocoder.geocode).toHaveBeenCalledTimes(2);
  });

  it('el reporte CSV escapa comas y comillas', () => {
    const csv = toCsv([
      {
        person_id: 1,
        query: 'Calle "A", 12',
        source: 'GOOGLE_GEOCODING',
        outcome: 'SAVED',
        precision: 'EXACT',
        lat: -27.4,
        lng: -58.9,
        formatted_address: 'x',
        detail: '',
      },
    ]);
    expect(csv.split('\n')[1]).toBe(
      '1,SAVED,GOOGLE_GEOCODING,EXACT,-27.4,-58.9,"Calle ""A"", 12",x,',
    );
  });
});

describe('resolveShortLink', () => {
  it('sigue las redirecciones hasta una URL con coordenadas', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce({
      status: 302,
      headers: { get: () => 'https://maps.google.com/?q=-27.45,-58.98' },
    });
    expect(await resolveShortLink('https://maps.app.goo.gl/x', fetchMock)).toBe(
      'https://maps.google.com/?q=-27.45,-58.98',
    );
  });

  it('si no redirige, devuelve null', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({ status: 404, headers: { get: () => null } });
    expect(
      await resolveShortLink('https://maps.app.goo.gl/x', fetchMock),
    ).toBeNull();
  });
});
