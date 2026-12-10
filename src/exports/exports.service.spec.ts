import { Workbook } from 'exceljs';
import { Decimal } from '@prisma/client/runtime/library';
import { ExportsService } from './exports.service';

const readSheet = async (buffer: Buffer, index = 0) => {
  const workbook = new Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[index];
  const rows: unknown[][] = [];
  sheet.eachRow({ includeEmpty: true }, (row) => {
    rows.push((row.values as unknown[]).slice(1));
  });
  return { workbook, sheet, rows };
};

describe('ExportsService', () => {
  const prismaMock = {
    person: { findMany: jest.fn() },
    price_list: { findFirst: jest.fn(), findMany: jest.fn() },
    subscription_plan: { findMany: jest.fn() },
  };
  const service = new ExportsService(prismaMock as any);

  beforeEach(() => jest.clearAllMocks());

  describe('buildClientsWorkbook', () => {
    it('resuelve la lista de precios y los abonos de cada cliente', async () => {
      prismaMock.price_list.findFirst.mockResolvedValue({
        name: 'Lista General',
      });
      prismaMock.person.findMany.mockResolvedValue([
        {
          person_id: 1,
          name: 'Juan Pérez',
          alias: null,
          address: 'Calle 1',
          phone: '3624000001',
          type: 'PLAN',
          locality: { name: 'Resistencia' },
          zone: { name: 'Zona 1' },
          client_contract: [],
          customer_subscription: [
            {
              collection_day: 10,
              subscription_plan: {
                name: 'PROMO 12 BIDONES',
                price: new Decimal('63500'),
              },
            },
          ],
        },
        {
          person_id: 2,
          name: 'Ana Gómez',
          alias: 'Empresa SA',
          address: 'Calle 2',
          phone: '3624000002',
          type: 'PLAN',
          locality: null,
          zone: null,
          client_contract: [
            { price_list: { name: 'Lista Contrato', is_active: true } },
            { price_list: { name: 'Lista Borrada', is_active: false } },
          ],
          customer_subscription: [
            {
              collection_day: 5,
              subscription_plan: { name: 'Plan A', price: new Decimal('100') },
            },
            {
              collection_day: 20,
              subscription_plan: { name: 'Plan B', price: new Decimal('50.5') },
            },
          ],
        },
        {
          person_id: 3,
          name: 'Luis Díaz',
          alias: null,
          address: null,
          phone: '3624000003',
          type: 'INDIVIDUAL',
          locality: null,
          zone: null,
          client_contract: [],
          customer_subscription: [],
        },
      ]);

      const { sheet, rows } = await readSheet(
        await service.buildClientsWorkbook(),
      );

      expect(rows[0]).toEqual([
        'Código',
        'Nombre y Apellido',
        'Dirección',
        'Lista de Precio',
        'Abono',
        'Precio Abono',
        'Día de Cobro',
        'Empresa',
        'Teléfono',
        'Localidad',
        'Zona',
        'Tipo',
      ]);
      expect(rows[1]).toEqual([
        1,
        'Juan Pérez',
        'Calle 1',
        'Lista General',
        'PROMO 12 BIDONES',
        63500,
        10,
        '',
        '3624000001',
        'Resistencia',
        'Zona 1',
        'Abono',
      ]);
      expect(rows[2].slice(3, 8)).toEqual([
        'Lista Contrato',
        'Plan A / Plan B',
        150.5,
        '5 / 20',
        'Empresa SA',
      ]);
      expect(rows[3][3]).toBe('Lista General');
      expect(rows[3][4]).toBe('');
      expect(rows[3][5]).toBeUndefined();
      expect(rows[3][6]).toBeUndefined();
      expect(rows[3][11]).toBe('Individual');
      expect(rows).toHaveLength(4);
      expect(sheet.getCell('F2').numFmt).toBe('"$"#,##0.00');
    });
  });

  describe('buildPriceListsWorkbook', () => {
    const product = (id: number, description: string, category: string) => ({
      product_id: id,
      description,
      product_category: { name: category },
    });

    beforeEach(() => {
      prismaMock.price_list.findMany.mockResolvedValue([
        {
          price_list_id: 1,
          name: 'Lista A',
          price_list_item: [
            {
              unit_price: new Decimal('1500'),
              product: product(10, 'Bidón 20L', 'Agua'),
            },
            {
              unit_price: new Decimal('800.5'),
              product: product(11, 'Dispenser', 'Equipos'),
            },
          ],
        },
        {
          price_list_id: 2,
          name: 'Lista B',
          price_list_item: [
            {
              unit_price: new Decimal('1400'),
              product: product(10, 'Bidón 20L', 'Agua'),
            },
          ],
        },
      ]);
      prismaMock.subscription_plan.findMany.mockResolvedValue([
        {
          subscription_plan_id: 29,
          name: 'PROMO 12 BIDONES (2 F/C)',
          description: null,
          price: new Decimal('63500'),
          subscription_plan_product: [
            { product_quantity: 12, product: { description: 'Bidón 20L' } },
            { product_quantity: 2, product: { description: 'Fría/Calor' } },
          ],
          _count: { customer_subscription: 37 },
        },
        {
          subscription_plan_id: 30,
          name: 'Plan sin precio',
          description: 'Canje',
          price: null,
          subscription_plan_product: [],
          _count: { customer_subscription: 0 },
        },
      ]);
    });

    it('arma una columna por lista y una fila por producto', async () => {
      const { workbook, sheet, rows } = await readSheet(
        await service.buildPriceListsWorkbook(),
      );

      expect(workbook.worksheets.map((s) => s.name)).toEqual([
        'Listas de Precios',
        'Abonos',
      ]);
      expect(rows[0]).toEqual([
        'Código',
        'Producto',
        'Categoría',
        'Lista A',
        'Lista B',
      ]);
      expect(rows[1]).toEqual([10, 'Bidón 20L', 'Agua', 1500, 1400]);
      expect(rows[2].slice(0, 4)).toEqual([11, 'Dispenser', 'Equipos', 800.5]);
      expect(rows[2][4]).toBeUndefined();
      expect(sheet.getCell('D2').numFmt).toBe('"$"#,##0.00');
    });

    it('lista los abonos activos con precio y productos', async () => {
      const { sheet, rows } = await readSheet(
        await service.buildPriceListsWorkbook(),
        1,
      );

      expect(rows[0]).toEqual([
        'Código',
        'Abono',
        'Precio',
        'Productos',
        'Clientes Activos',
        'Descripción',
      ]);
      expect(rows[1]).toEqual([
        29,
        'PROMO 12 BIDONES (2 F/C)',
        63500,
        '12 x Bidón 20L, 2 x Fría/Calor',
        37,
        '',
      ]);
      expect(rows[2]).toEqual([
        30,
        'Plan sin precio',
        undefined,
        '',
        0,
        'Canje',
      ]);
      expect(sheet.getCell('C2').numFmt).toBe('"$"#,##0.00');
    });
  });
});
