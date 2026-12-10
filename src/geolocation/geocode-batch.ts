import { Prisma, PrismaClient } from '@prisma/client';
import {
  GEO_PRECISION,
  GEO_SOURCE,
  GeoPoint,
  GeoPrecision,
  ServiceArea,
  extractUrl,
  isInsideArea,
  isShortMapsLink,
  midpoint,
  parseBetween,
  parseCorner,
  parseCoordinatesFromText,
  roundCoordinate,
} from './geo.rules';
import { GeocodeResult } from './google-geocoder';

export interface GeocodeCandidate {
  person_id: number;
  address: string | null;
  locality: string | null;
  province: string | null;
  /** Texto con un link de Google Maps o coordenadas (AguaRica: person.location). */
  location_text?: string | null;
}

/** Sin localidad, Google puede encontrar la misma calle en otro pueblo. */
const NO_LOCALITY_NOTE =
  'sin localidad: se marca aproximado para revisar en el mapa';

export type BatchOutcome =
  | 'SAVED'
  | 'FOUND_NOT_SAVED'
  | 'APPROXIMATE_SKIPPED'
  | 'NOT_FOUND'
  | 'NO_ADDRESS'
  | 'OUT_OF_AREA'
  | 'ALREADY_LOCATED'
  | 'ERROR';

export interface BatchRow {
  person_id: number;
  query: string;
  source: string;
  outcome: BatchOutcome;
  precision: GeoPrecision | '';
  lat: number | '';
  lng: number | '';
  formatted_address: string;
  detail: string;
}

export interface BatchOptions {
  apply: boolean;
  includeApproximate: boolean;
  /**
   * Guardar como aproximado el punto de Google cuando encontró la misma calle
   * pero no la altura (el centro de la calle). Requiere localidad.
   */
  includeApproximateSameStreet?: boolean;
  delayMs: number;
}

export interface Geocoder {
  geocode(address: string): Promise<GeocodeResult>;
  /** Cruce de dos calles; si el geocodificador no lo soporta, se omite. */
  geocodeIntersection?(
    streetA: string,
    streetB: string,
    context: string,
  ): Promise<GeocodeResult>;
}

type RedirectFetch = (
  url: string,
  init: { redirect: 'manual'; signal?: AbortSignal },
) => Promise<{ status: number; headers: { get(name: string): string | null } }>;

/** Sigue un link corto de Google Maps hasta la URL final (sin API key). */
export async function resolveShortLink(
  url: string,
  fetchImpl: RedirectFetch = (u, init) => fetch(u, init),
): Promise<string | null> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetchImpl(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });
    const next = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !next) {
      return hop === 0 ? null : current;
    }
    current = new URL(next, current).toString();
    if (parseCoordinatesFromText(current)) return current;
  }
  return current;
}

export function buildQuery(candidate: GeocodeCandidate): string {
  return [
    candidate.address,
    candidate.locality,
    candidate.province,
    'Argentina',
  ]
    .map((part) => part?.trim())
    .filter((part) => part)
    .join(', ');
}

/**
 * Ubica una lista de clientes. Solo guarda si `apply` y nunca pisa un punto de
 * administración, de un link de Maps o del GPS del chofer.
 */
export async function runGeocodeBatch(
  prisma: PrismaClient,
  geocoder: Geocoder | null,
  area: ServiceArea,
  candidates: GeocodeCandidate[],
  options: BatchOptions,
  hooks: {
    resolveLink?: (url: string) => Promise<string | null>;
    log?: (message: string) => void;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<{ rows: BatchRow[]; aborted: string | null }> {
  const resolveLink = hooks.resolveLink ?? ((url) => resolveShortLink(url));
  const log = hooks.log ?? (() => undefined);
  const sleep =
    hooks.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const rows: BatchRow[] = [];

  for (const [index, candidate] of candidates.entries()) {
    const query = buildQuery(candidate);
    const base = {
      person_id: candidate.person_id,
      query,
      formatted_address: '',
      detail: '',
    };

    // 1) Link de Google Maps o coordenadas que ya tenía el cliente.
    const fromLink = await pointFromLocationText(
      candidate.location_text,
      resolveLink,
    );
    if (fromLink && isInsideArea(fromLink, area)) {
      const outcome = await save(
        prisma,
        candidate.person_id,
        fromLink,
        GEO_SOURCE.MAPS_LINK,
        GEO_PRECISION.EXACT,
        options.apply,
      );
      rows.push({
        ...base,
        source: GEO_SOURCE.MAPS_LINK,
        outcome,
        precision: GEO_PRECISION.EXACT,
        lat: fromLink.lat,
        lng: fromLink.lng,
      });
      continue;
    }
    // Un link que cae fuera de la zona no se usa: se intenta por dirección.
    if (fromLink) {
      base.detail = `link de Maps fuera de la zona (${fromLink.lat}, ${fromLink.lng})`;
    }

    // 2) Geocodificación de la dirección.
    if (!candidate.address?.trim()) {
      rows.push({
        ...base,
        source: '',
        outcome: 'NO_ADDRESS',
        precision: '',
        lat: '',
        lng: '',
      });
      continue;
    }
    if (!geocoder) {
      rows.push({
        ...base,
        source: '',
        outcome: 'ERROR',
        precision: '',
        lat: '',
        lng: '',
        detail: 'Sin GOOGLE_GEOCODING_API_KEY',
      });
      continue;
    }
    // 2.a) Esquina o entre calles: se ubica el cruce (requiere localidad,
    // porque el mismo cruce puede existir en Resistencia y en Corrientes).
    const byCorner = await locateByCorners(geocoder, candidate);
    if (byCorner && 'abort' in byCorner) {
      log(byCorner.abort);
      return { rows, aborted: byCorner.abort };
    }
    if (byCorner && 'point' in byCorner) {
      const outcome = await save(
        prisma,
        candidate.person_id,
        byCorner.point,
        GEO_SOURCE.GOOGLE_GEOCODING,
        GEO_PRECISION.INTERPOLATED,
        options.apply,
      );
      rows.push({
        ...base,
        source: GEO_SOURCE.GOOGLE_GEOCODING,
        outcome,
        precision: GEO_PRECISION.INTERPOLATED,
        lat: byCorner.point.lat,
        lng: byCorner.point.lng,
        formatted_address: byCorner.formatted_address,
        detail: byCorner.kind,
      });
      if (options.delayMs > 0) await sleep(options.delayMs);
      continue;
    }

    const result = await geocoder.geocode(query);
    if (index < candidates.length - 1 && options.delayMs > 0) {
      await sleep(options.delayMs);
    }
    if (result.status === 'QUOTA_EXCEEDED' || result.status === 'DENIED') {
      const reason =
        `Google respondió ${result.status}: ${result.detail ?? ''}`.trim();
      log(reason);
      return { rows, aborted: reason };
    }
    const geo = {
      source: GEO_SOURCE.GOOGLE_GEOCODING,
      formatted_address: result.formatted_address ?? '',
    };
    if (result.status === 'NOT_FOUND') {
      rows.push({
        ...base,
        ...geo,
        outcome: 'NOT_FOUND',
        precision: '',
        lat: '',
        lng: '',
      });
      continue;
    }
    if (result.status === 'OUT_OF_AREA') {
      rows.push({
        ...base,
        ...geo,
        outcome: 'OUT_OF_AREA',
        precision: '',
        lat: result.point?.lat ?? '',
        lng: result.point?.lng ?? '',
      });
      continue;
    }
    if (result.status === 'OK' && !candidate.locality?.trim()) {
      result.precision = GEO_PRECISION.APPROXIMATE;
      base.detail = [base.detail, NO_LOCALITY_NOTE].filter(Boolean).join('; ');
    }
    if (result.status !== 'OK' || !result.point || !result.precision) {
      rows.push({
        ...base,
        ...geo,
        outcome: 'ERROR',
        precision: '',
        lat: '',
        lng: '',
        detail: result.detail ?? result.status,
      });
      continue;
    }
    const keepSameStreet =
      result.precision === GEO_PRECISION.APPROXIMATE &&
      !!options.includeApproximateSameStreet &&
      !!result.street_match &&
      !!candidate.locality?.trim();
    if (keepSameStreet) {
      base.detail = [base.detail, 'centro de la calle (aproximado)']
        .filter(Boolean)
        .join('; ');
    }
    if (
      result.precision === GEO_PRECISION.APPROXIMATE &&
      !options.includeApproximate &&
      !keepSameStreet
    ) {
      rows.push({
        ...base,
        ...geo,
        outcome: 'APPROXIMATE_SKIPPED',
        precision: result.precision,
        lat: result.point.lat,
        lng: result.point.lng,
      });
      continue;
    }
    const outcome = await save(
      prisma,
      candidate.person_id,
      result.point,
      GEO_SOURCE.GOOGLE_GEOCODING,
      result.precision,
      options.apply,
    );
    rows.push({
      ...base,
      ...geo,
      outcome,
      precision: result.precision,
      lat: result.point.lat,
      lng: result.point.lng,
    });

    if ((index + 1) % 50 === 0)
      log(`${index + 1}/${candidates.length} procesados`);
  }
  return { rows, aborted: null };
}

/**
 * "A y B" → el cruce. "A e/ B y C" → el medio de la cuadra entre los dos
 * cruces. Devuelve null si no aplica o Google no encontró el cruce.
 */
async function locateByCorners(
  geocoder: Geocoder,
  candidate: GeocodeCandidate,
): Promise<
  | { point: GeoPoint; kind: string; formatted_address: string }
  | { abort: string }
  | null
> {
  if (!geocoder.geocodeIntersection || !candidate.locality?.trim()) return null;
  const context = buildQuery({ ...candidate, address: null });
  const fail = (r: GeocodeResult) =>
    r.status === 'QUOTA_EXCEEDED' || r.status === 'DENIED'
      ? { abort: `Google respondió ${r.status}: ${r.detail ?? ''}`.trim() }
      : null;

  const corner = parseCorner(candidate.address);
  if (corner) {
    const r = await geocoder.geocodeIntersection(corner[0], corner[1], context);
    if (fail(r)) return fail(r);
    return r.status === 'OK' && r.point
      ? {
          point: r.point,
          kind: 'esquina',
          formatted_address: r.formatted_address ?? '',
        }
      : null;
  }

  const between = parseBetween(candidate.address);
  if (between) {
    const a = await geocoder.geocodeIntersection(
      between.street,
      between.from,
      context,
    );
    if (fail(a)) return fail(a);
    const b = await geocoder.geocodeIntersection(
      between.street,
      between.to,
      context,
    );
    if (fail(b)) return fail(b);
    if (a.status === 'OK' && a.point && b.status === 'OK' && b.point) {
      return {
        point: midpoint(a.point, b.point),
        kind: 'entre calles',
        formatted_address: `${a.formatted_address ?? ''} / ${b.formatted_address ?? ''}`,
      };
    }
  }
  return null;
}

async function pointFromLocationText(
  text: string | null | undefined,
  resolveLink: (url: string) => Promise<string | null>,
): Promise<GeoPoint | null> {
  const direct = parseCoordinatesFromText(text);
  if (direct) return direct;
  if (!isShortMapsLink(text)) return null;
  const url = extractUrl(text);
  if (!url) return null;
  try {
    return parseCoordinatesFromText(await resolveLink(url));
  } catch {
    return null;
  }
}

async function save(
  prisma: PrismaClient,
  personId: number,
  point: GeoPoint,
  source: string,
  precision: GeoPrecision,
  apply: boolean,
): Promise<BatchOutcome> {
  if (!apply) return 'FOUND_NOT_SAVED';
  // Solo clientes sin punto o con un punto de geocodificación anterior.
  const where: Prisma.personWhereInput = {
    person_id: personId,
    OR: [{ geo_source: null }, { geo_source: GEO_SOURCE.GOOGLE_GEOCODING }],
  };
  const updated = await prisma.person.updateMany({
    where,
    data: {
      lat: roundCoordinate(point.lat),
      lng: roundCoordinate(point.lng),
      geo_source: source,
      geo_precision: precision,
      geo_updated_at: new Date(),
    },
  });
  return updated.count === 1 ? 'SAVED' : 'ALREADY_LOCATED';
}

export function toCsv(rows: BatchRow[]): string {
  const header = [
    'person_id',
    'resultado',
    'origen',
    'precision',
    'lat',
    'lng',
    'consulta',
    'direccion_google',
    'detalle',
  ];
  const escape = (value: string | number) => {
    const text = String(value);
    return /[",\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [
    header.join(','),
    ...rows.map((r) =>
      [
        r.person_id,
        r.outcome,
        r.source,
        r.precision,
        r.lat,
        r.lng,
        r.query,
        r.formatted_address,
        r.detail,
      ]
        .map(escape)
        .join(','),
    ),
  ].join('\n');
}
