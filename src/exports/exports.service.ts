import { Injectable } from '@nestjs/common';
import { ContractStatus, SubscriptionStatus } from '@prisma/client';
import { Workbook, Worksheet } from 'exceljs';
import { BUSINESS_CONFIG } from '../common/config/business.config';
import { PrismaService } from '../prisma/prisma.service';

const PERSON_TYPE_LABELS: Record<string, string> = {
  INDIVIDUAL: 'Individual',
  PLAN: 'Abono',
  PROSPECT: 'Prospecto',
};

const PRICE_FORMAT = '"$"#,##0.00';

@Injectable()
export class ExportsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Excel de clientes activos con la lista de precios y los abonos activos.
   * La lista sale de los contratos vigentes del cliente; sin contrato
   * vigente, el cliente usa la lista general. Si el cliente tiene más de
   * un abono activo, se listan todos y el precio es la suma.
   */
  async buildClientsWorkbook(): Promise<Buffer> {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [persons, defaultPriceList] = await Promise.all([
      this.prisma.person.findMany({
        where: { is_active: true },
        orderBy: { person_id: 'asc' },
        select: {
          person_id: true,
          name: true,
          alias: true,
          address: true,
          phone: true,
          type: true,
          locality: { select: { name: true } },
          zone: { select: { name: true } },
          client_contract: {
            where: {
              status: ContractStatus.ACTIVE,
              start_date: { lte: today },
              OR: [{ end_date: null }, { end_date: { gte: today } }],
            },
            orderBy: [{ start_date: 'desc' }, { contract_id: 'desc' }],
            select: {
              price_list: { select: { name: true, is_active: true } },
            },
          },
          customer_subscription: {
            where: { status: SubscriptionStatus.ACTIVE, is_active: true },
            orderBy: { subscription_id: 'asc' },
            select: {
              collection_day: true,
              subscription_plan: { select: { name: true, price: true } },
            },
          },
        },
      }),
      this.prisma.price_list.findFirst({
        where: {
          price_list_id: BUSINESS_CONFIG.PRICING.DEFAULT_PRICE_LIST_ID,
          is_active: true,
        },
        select: { name: true },
      }),
    ]);

    const defaultName =
      defaultPriceList?.name ??
      BUSINESS_CONFIG.PRICING.STANDARD_PRICE_LIST_NAME;

    const workbook = this.createWorkbook();
    const sheet = workbook.addWorksheet('Clientes', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      { header: 'Código', key: 'code', width: 10 },
      { header: 'Nombre y Apellido', key: 'name', width: 35 },
      { header: 'Dirección', key: 'address', width: 40 },
      { header: 'Lista de Precio', key: 'priceList', width: 30 },
      { header: 'Abono', key: 'plan', width: 35 },
      {
        header: 'Precio Abono',
        key: 'planPrice',
        width: 14,
        style: { numFmt: PRICE_FORMAT },
      },
      { header: 'Día de Cobro', key: 'collectionDay', width: 13 },
      { header: 'Empresa', key: 'alias', width: 25 },
      { header: 'Teléfono', key: 'phone', width: 16 },
      { header: 'Localidad', key: 'locality', width: 20 },
      { header: 'Zona', key: 'zone', width: 20 },
      { header: 'Tipo', key: 'type', width: 12 },
    ];

    for (const person of persons) {
      const priceLists = new Set<string>();
      for (const contract of person.client_contract) {
        if (contract.price_list.is_active) {
          priceLists.add(contract.price_list.name);
        }
      }

      const subscriptions = person.customer_subscription;
      const plans = subscriptions.map((s) => s.subscription_plan.name);
      const prices = subscriptions
        .map((s) => s.subscription_plan.price)
        .filter((p) => p !== null);
      const days = [
        ...new Set(
          subscriptions
            .map((s) => s.collection_day)
            .filter((d): d is number => d !== null),
        ),
      ];

      sheet.addRow({
        code: person.person_id,
        name: person.name ?? '',
        address: person.address ?? '',
        priceList:
          priceLists.size > 0 ? [...priceLists].join(' / ') : defaultName,
        plan: plans.join(' / '),
        planPrice:
          prices.length > 0
            ? prices.reduce((sum, p) => sum + Number(p), 0)
            : null,
        collectionDay:
          days.length === 1
            ? days[0]
            : days.length > 1
              ? days.join(' / ')
              : null,
        alias: person.alias ?? '',
        phone: person.phone,
        locality: person.locality?.name ?? '',
        zone: person.zone?.name ?? '',
        type: PERSON_TYPE_LABELS[person.type] ?? person.type,
      });
    }

    this.styleHeader(sheet);
    return this.toBuffer(workbook);
  }

  /**
   * Excel de precios:
   * - "Listas de Precios": una fila por producto y una columna por lista
   *   activa (celda vacía si el producto no está en esa lista).
   * - "Abonos": planes de abono activos con su precio y productos.
   */
  async buildPriceListsWorkbook(): Promise<Buffer> {
    const [priceLists, plans] = await Promise.all([
      this.prisma.price_list.findMany({
        where: { is_active: true },
        orderBy: [{ is_default: 'desc' }, { name: 'asc' }],
        select: {
          price_list_id: true,
          name: true,
          price_list_item: {
            where: { product: { is_active: true } },
            select: {
              unit_price: true,
              product: {
                select: {
                  product_id: true,
                  description: true,
                  product_category: { select: { name: true } },
                },
              },
            },
          },
        },
      }),
      this.prisma.subscription_plan.findMany({
        where: { is_active: true },
        orderBy: { name: 'asc' },
        select: {
          subscription_plan_id: true,
          name: true,
          description: true,
          price: true,
          subscription_plan_product: {
            orderBy: { spp_id: 'asc' },
            select: {
              product_quantity: true,
              product: { select: { description: true } },
            },
          },
          _count: {
            select: {
              customer_subscription: {
                where: { status: SubscriptionStatus.ACTIVE, is_active: true },
              },
            },
          },
        },
      }),
    ]);

    const workbook = this.createWorkbook();
    this.addPriceListsSheet(workbook, priceLists);
    this.addPlansSheet(workbook, plans);
    return this.toBuffer(workbook);
  }

  private addPriceListsSheet(
    workbook: Workbook,
    priceLists: {
      price_list_id: number;
      name: string;
      price_list_item: {
        unit_price: unknown;
        product: {
          product_id: number;
          description: string;
          product_category: { name: string } | null;
        };
      }[];
    }[],
  ): void {
    type ProductRow = {
      product_id: number;
      description: string;
      category: string;
      prices: Map<number, number>;
    };
    const products = new Map<number, ProductRow>();
    for (const list of priceLists) {
      for (const item of list.price_list_item) {
        const { product } = item;
        let row = products.get(product.product_id);
        if (!row) {
          row = {
            product_id: product.product_id,
            description: product.description,
            category: product.product_category?.name ?? '',
            prices: new Map(),
          };
          products.set(product.product_id, row);
        }
        row.prices.set(list.price_list_id, Number(item.unit_price));
      }
    }

    const rows = [...products.values()].sort(
      (a, b) =>
        a.category.localeCompare(b.category, 'es') ||
        a.description.localeCompare(b.description, 'es'),
    );

    const sheet = workbook.addWorksheet('Listas de Precios', {
      views: [{ state: 'frozen', xSplit: 3, ySplit: 1 }],
    });
    sheet.columns = [
      { header: 'Código', key: 'code', width: 10 },
      { header: 'Producto', key: 'description', width: 40 },
      { header: 'Categoría', key: 'category', width: 20 },
      ...priceLists.map((list) => ({
        header: list.name,
        key: `pl_${list.price_list_id}`,
        width: Math.max(14, list.name.length + 2),
        style: { numFmt: PRICE_FORMAT },
      })),
    ];

    for (const row of rows) {
      const values: Record<string, string | number | null> = {
        code: row.product_id,
        description: row.description,
        category: row.category,
      };
      for (const list of priceLists) {
        values[`pl_${list.price_list_id}`] =
          row.prices.get(list.price_list_id) ?? null;
      }
      sheet.addRow(values);
    }

    this.styleHeader(sheet);
  }

  private addPlansSheet(
    workbook: Workbook,
    plans: {
      subscription_plan_id: number;
      name: string;
      description: string | null;
      price: unknown;
      subscription_plan_product: {
        product_quantity: number;
        product: { description: string };
      }[];
      _count: { customer_subscription: number };
    }[],
  ): void {
    const sheet = workbook.addWorksheet('Abonos', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      { header: 'Código', key: 'code', width: 10 },
      { header: 'Abono', key: 'name', width: 40 },
      {
        header: 'Precio',
        key: 'price',
        width: 14,
        style: { numFmt: PRICE_FORMAT },
      },
      { header: 'Productos', key: 'products', width: 45 },
      { header: 'Clientes Activos', key: 'clients', width: 16 },
      { header: 'Descripción', key: 'description', width: 40 },
    ];

    for (const plan of plans) {
      sheet.addRow({
        code: plan.subscription_plan_id,
        name: plan.name,
        price: plan.price === null ? null : Number(plan.price),
        products: plan.subscription_plan_product
          .map((p) => `${p.product_quantity} x ${p.product.description}`)
          .join(', '),
        clients: plan._count.customer_subscription,
        description: plan.description ?? '',
      });
    }

    this.styleHeader(sheet);
  }

  private createWorkbook(): Workbook {
    const workbook = new Workbook();
    workbook.creator = 'AguaViva';
    workbook.created = new Date();
    return workbook;
  }

  private styleHeader(sheet: Worksheet): void {
    const header = sheet.getRow(1);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1F4E79' },
    };
    header.alignment = { vertical: 'middle' };
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: sheet.columnCount },
    };
  }

  private async toBuffer(workbook: Workbook): Promise<Buffer> {
    const data = await workbook.xlsx.writeBuffer();
    return Buffer.from(data as ArrayBuffer);
  }
}
