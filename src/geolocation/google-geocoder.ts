import {
  GEO_PRECISION,
  GeoPoint,
  GeoPrecision,
  ServiceArea,
  isInsideArea,
} from './geo.rules';

export type GeocodeStatus =
  | 'OK'
  | 'NOT_FOUND'
  | 'OUT_OF_AREA'
  | 'QUOTA_EXCEEDED'
  | 'DENIED'
  | 'ERROR';

export interface GeocodeResult {
  status: GeocodeStatus;
  point?: GeoPoint;
  precision?: GeoPrecision;
  formatted_address?: string;
  detail?: string;
  /** Google devolvió la misma calle que se pidió (con o sin la altura). */
  street_match?: boolean;
}

type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown> }>;

interface GoogleResponse {
  status: string;
  error_message?: string;
  results?: Array<{
    formatted_address?: string;
    partial_match?: boolean;
    types?: string[];
    address_components?: Array<{ long_name: string; types: string[] }>;
    geometry?: {
      location?: { lat: number; lng: number };
      location_type?: string;
    };
  }>;
}

/**
 * Geocodificación con la API de Google (Geocoding API). Busca solo en
 * Argentina, prioriza la zona de operación y descarta lo que cae afuera.
 */
export class GoogleGeocoder {
  constructor(
    private readonly apiKey: string,
    private readonly area: ServiceArea,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly timeoutMs = 10000,
  ) {
    if (!apiKey) throw new Error('Falta GOOGLE_GEOCODING_API_KEY');
  }

  /** Consulta a Google; un error de red o de cuota vuelve como resultado. */
  private async request(
    address: string,
  ): Promise<{ body: GoogleResponse } | { failure: GeocodeResult }> {
    const params = new URLSearchParams({
      address,
      components: 'country:AR',
      region: 'ar',
      language: 'es',
      bounds: `${this.area.south},${this.area.west}|${this.area.north},${this.area.east}`,
      key: this.apiKey,
    });
    let body: GoogleResponse;
    try {
      const response = await this.fetchImpl(
        `https://maps.googleapis.com/maps/api/geocode/json?${params.toString()}`,
        { signal: AbortSignal.timeout(this.timeoutMs) },
      );
      body = (await response.json()) as GoogleResponse;
    } catch (error) {
      return {
        failure: {
          status: 'ERROR',
          detail: error instanceof Error ? error.message : String(error),
        },
      };
    }

    if (body.status === 'ZERO_RESULTS') {
      return { failure: { status: 'NOT_FOUND' } };
    }
    if (
      body.status === 'OVER_QUERY_LIMIT' ||
      body.status === 'OVER_DAILY_LIMIT'
    ) {
      return {
        failure: { status: 'QUOTA_EXCEEDED', detail: body.error_message },
      };
    }
    if (body.status === 'REQUEST_DENIED') {
      return { failure: { status: 'DENIED', detail: body.error_message } };
    }
    if (body.status !== 'OK' || !body.results?.length) {
      return {
        failure: { status: 'ERROR', detail: body.error_message ?? body.status },
      };
    }
    return { body };
  }

  async geocode(address: string): Promise<GeocodeResult> {
    const response = await this.request(address);
    if ('failure' in response) return response.failure;

    const best = response.body.results[0];
    const location = best.geometry?.location;
    if (!location) return { status: 'NOT_FOUND' };
    const point = { lat: location.lat, lng: location.lng };
    if (!isInsideArea(point, this.area)) {
      return {
        status: 'OUT_OF_AREA',
        point,
        formatted_address: best.formatted_address,
      };
    }

    return {
      status: 'OK',
      point,
      precision:
        best.partial_match && !matchesStreetAndNumber(address, best)
          ? GEO_PRECISION.APPROXIMATE
          : toPrecision(best.geometry?.location_type),
      formatted_address: best.formatted_address,
      street_match: matchesStreet(address, best),
    };
  }

  /**
   * Cruce de dos calles ("Salta & Bahía Blanca, Resistencia, Chaco").
   * Solo vale si Google responde que encontró una intersección y cae en la
   * zona; queda INTERPOLATED (el cliente está en una de las cuatro esquinas).
   */
  async geocodeIntersection(
    streetA: string,
    streetB: string,
    context: string,
  ): Promise<GeocodeResult> {
    const response = await this.request(
      [`${streetA} & ${streetB}`, context].filter(Boolean).join(', '),
    );
    if ('failure' in response) return response.failure;

    const best = response.body.results[0];
    const location = best.geometry?.location;
    if (!location || !best.types?.includes('intersection')) {
      return { status: 'NOT_FOUND', detail: 'Google no encontró el cruce' };
    }
    const point = { lat: location.lat, lng: location.lng };
    if (!isInsideArea(point, this.area)) {
      return {
        status: 'OUT_OF_AREA',
        point,
        formatted_address: best.formatted_address,
      };
    }
    return {
      status: 'OK',
      point,
      precision: GEO_PRECISION.INTERPOLATED,
      formatted_address: best.formatted_address,
    };
  }
}

/** ROOFTOP: la casa; RANGE_INTERPOLATED: entre alturas; el resto, aproximado. */
export function toPrecision(locationType?: string): GeoPrecision {
  if (locationType === 'ROOFTOP') return GEO_PRECISION.EXACT;
  if (locationType === 'RANGE_INTERPOLATED') return GEO_PRECISION.INTERPOLATED;
  return GEO_PRECISION.APPROXIMATE;
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Palabras que no identifican la calle. */
const STREET_FILLERS = new Set([
  'av',
  'av.',
  'avda',
  'avenida',
  'calle',
  'pje',
  'pasaje',
  'de',
  'del',
  'la',
  'las',
  'los',
  'el',
]);

/**
 * Una coincidencia parcial de Google sirve si igual encontró la misma calle y
 * la misma altura que se pidió: la parte que no coincidió es otro dato (código
 * postal, barrio, localidad). Si cambió la calle o la altura, no sirve.
 */
export function matchesStreetAndNumber(
  query: string,
  result: {
    address_components?: Array<{ long_name: string; types: string[] }>;
  },
): boolean {
  const street = normalize(query.split(',')[0] ?? '');
  const queryNumber = street.match(/\b(\d{1,5})\b/)?.[1];
  const components = result.address_components ?? [];
  const component = (type: string) =>
    components.find((c) => c.types.includes(type))?.long_name ?? '';
  const resultNumber = component('street_number').trim();
  if (!queryNumber || !resultNumber || queryNumber !== resultNumber) {
    return false;
  }
  return matchesStreet(query, result);
}

/**
 * Google devolvió la misma calle que se pidió, aunque no la altura: todas las
 * palabras que identifican la calle aparecen en la calle del resultado.
 */
export function matchesStreet(
  query: string,
  result: {
    address_components?: Array<{ long_name: string; types: string[] }>;
  },
): boolean {
  const street = normalize(query.split(',')[0] ?? '');
  const route = normalize(
    result.address_components?.find((c) => c.types.includes('route'))
      ?.long_name ?? '',
  );
  if (!route) return false;
  const words = street
    .replace(/\b\d{1,5}\b/g, ' ')
    .split(/[\s.]+/)
    .filter((w) => w.length > 1 && !STREET_FILLERS.has(w));
  return words.length > 0 && words.every((w) => route.includes(w));
}
