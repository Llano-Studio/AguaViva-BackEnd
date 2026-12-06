/**
 * Datos de demostración para probar la app del chofer y la ubicación de
 * clientes en un entorno LOCAL.
 *
 * Crea (o vuelve a dejar como al principio):
 * - un chofer con usuario y contraseña de prueba y su móvil;
 * - seis clientes en Resistencia con distintos casos de ubicación;
 * - una hoja de ruta para hoy con un pedido por cliente, lista para iniciar;
 * - stock en el camión para poder confirmar entregas.
 *
 * Uso:  npm run seed:demo-choferes            (necesita antes `npx prisma db seed`)
 *       npm run seed:demo-choferes -- --reset (descarta la hoja de hoy y arma otra)
 *
 * No corre con NODE_ENV=production.
 */
import { OrderType, PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const DRIVER_EMAIL = 'chofer.demo@aguas.local';
const DRIVER_PASSWORD = 'ChoferDemo2026!';
const VEHICLE_CODE = 'DEMO-1';
const DEPOT = { lat: -27.4934444, lng: -58.9435556 };

/** Clientes de prueba (direcciones de calles reales, datos inventados). */
const CUSTOMERS = [
  {
    phone: '3624999001',
    name: 'Demo · Ubicado por administración',
    address: 'Av. Sarmiento 1500',
    point: { lat: -27.43911, lng: -58.97302 },
    source: 'ADMIN',
    precision: 'EXACT',
  },
  {
    phone: '3624999002',
    name: 'Demo · Ubicado por GPS del chofer',
    address: 'Junín 300',
    point: { lat: -27.459, lng: -58.9838 },
    source: 'DRIVER_GPS',
    precision: 'EXACT',
  },
  {
    phone: '3624999003',
    name: 'Demo · Google interpolado',
    address: 'Av. Alberdi 800',
    point: { lat: -27.4612, lng: -58.979 },
    source: 'GOOGLE_GEOCODING',
    precision: 'INTERPOLATED',
  },
  {
    phone: '3624999004',
    name: 'Demo · Google aproximado (revisar)',
    address: 'B° Golf Club Mz 5 Casa 3',
    point: { lat: -27.4697, lng: -58.9567 },
    source: 'GOOGLE_GEOCODING',
    precision: 'APPROXIMATE',
  },
  {
    phone: '3624999005',
    name: 'Demo · Sin ubicación',
    address: 'French 450',
    point: null,
    source: null,
    precision: null,
  },
  {
    phone: '3624999006',
    name: 'Demo · Sin ubicación (manzana)',
    address: 'Mz 12 Pc 4',
    point: null,
    source: null,
    precision: null,
  },
] as const;

const prisma = new PrismaClient();

/** Fecha de hoy en Buenos Aires como valor de una columna DATE. */
function todayBA(): Date {
  const ymd = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
  }).format(new Date());
  return new Date(`${ymd}T00:00:00.000Z`);
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('seed-demo-choferes no corre con NODE_ENV=production');
  }
  const reset = process.argv.includes('--reset');

  // Datos base del seed general.
  const locality = await prisma.locality.findFirst({ where: { code: 'RES' } });
  const zone = locality
    ? await prisma.zone.findFirst({
        where: { locality_id: locality.locality_id, code: 'CENTRO' },
      })
    : null;
  const saleChannel = await prisma.sale_channel.findFirst({
    orderBy: { sale_channel_id: 'asc' },
  });
  if (!locality || !zone || !saleChannel) {
    throw new Error('Faltan los datos base: corré antes `npx prisma db seed`.');
  }

  // Productos.
  const category =
    (await prisma.product_category.findFirst({
      where: { name: 'Demo choferes' },
    })) ??
    (await prisma.product_category.create({ data: { name: 'Demo choferes' } }));
  const product = async (
    description: string,
    price: number,
    returnable: boolean,
  ) =>
    (await prisma.product.findFirst({ where: { description } })) ??
    (await prisma.product.create({
      data: {
        category_id: category.category_id,
        description,
        price,
        is_returnable: returnable,
      },
    }));
  const bidon = await product('Bidón 20 L (demo)', 2000, true);
  const dispenser = await product('Dispenser (demo)', 15000, false);

  // Chofer y móvil.
  const password = await bcrypt.hash(DRIVER_PASSWORD, 10);
  const driver = await prisma.user.upsert({
    where: { email: DRIVER_EMAIL },
    update: { password, role: 'DRIVERS', centralUserId: null },
    create: {
      email: DRIVER_EMAIL,
      name: 'Chofer Demo',
      password,
      role: 'DRIVERS',
    },
  });
  const vehicle =
    (await prisma.vehicle.findFirst({ where: { code: VEHICLE_CODE } })) ??
    (await prisma.vehicle.create({
      data: { code: VEHICLE_CODE, name: 'Camión demo' },
    }));
  const vehicleZone = await prisma.vehicle_zone.findFirst({
    where: { vehicle_id: vehicle.vehicle_id, zone_id: zone.zone_id },
  });
  if (vehicleZone) {
    await prisma.vehicle_zone.update({
      where: { vehicle_zone_id: vehicleZone.vehicle_zone_id },
      data: { is_active: true },
    });
  } else {
    await prisma.vehicle_zone.create({
      data: {
        vehicle_id: vehicle.vehicle_id,
        zone_id: zone.zone_id,
        is_active: true,
      },
    });
  }
  const userVehicle = await prisma.user_vehicle.findFirst({
    where: { user_id: driver.id, vehicle_id: vehicle.vehicle_id },
  });
  if (!userVehicle) {
    await prisma.user_vehicle.create({
      data: {
        user_id: driver.id,
        vehicle_id: vehicle.vehicle_id,
        is_active: true,
      },
    });
  }

  // Clientes: cada corrida los deja con la ubicación inicial del caso.
  const customers = [];
  for (const c of CUSTOMERS) {
    const location = {
      lat: c.point?.lat ?? null,
      lng: c.point?.lng ?? null,
      geo_source: c.source,
      geo_precision: c.precision,
      geo_updated_at: c.point ? new Date() : null,
    };
    customers.push(
      await prisma.person.upsert({
        where: { phone: c.phone },
        update: {
          name: c.name,
          address: c.address,
          locality_id: locality.locality_id,
          zone_id: zone.zone_id,
          is_active: true,
          ...location,
        },
        create: {
          phone: c.phone,
          name: c.name,
          address: c.address,
          type: 'INDIVIDUAL',
          locality_id: locality.locality_id,
          zone_id: zone.zone_id,
          ...location,
        },
      }),
    );
  }

  // Hoja de ruta de hoy.
  const today = todayBA();
  let sheet = await prisma.route_sheet.findFirst({
    where: { driver_id: driver.id, delivery_date: today, is_active: true },
  });
  if (sheet && reset) {
    await prisma.route_sheet.update({
      where: { route_sheet_id: sheet.route_sheet_id },
      data: { is_active: false },
    });
    sheet = null;
  }

  if (!sheet) {
    const orderType = (
      Object.values(OrderType).includes('ONE_OFF' as OrderType)
        ? 'ONE_OFF'
        : 'REPLENISHMENT'
    ) as OrderType;
    sheet = await prisma.route_sheet.create({
      data: {
        driver_id: driver.id,
        vehicle_id: vehicle.vehicle_id,
        delivery_date: today,
        execution_status: 'PLANNED',
        route_notes: 'Hoja de demostración (seed-demo-choferes)',
      },
    });
    for (const [index, customer] of customers.entries()) {
      const quantity = 2 + (index % 3);
      const total = quantity * Number(bidon.price);
      const order = await prisma.order_header.create({
        data: {
          customer_id: customer.person_id,
          sale_channel_id: saleChannel.sale_channel_id,
          order_date: new Date(),
          scheduled_delivery_date: today,
          total_amount: total,
          paid_amount: 0,
          order_type: orderType,
          status: 'READY_FOR_DELIVERY',
          zone_id: zone.zone_id,
          notes: 'Pedido de demostración',
          order_item: {
            create: [
              {
                product_id: bidon.product_id,
                quantity,
                unit_price: bidon.price,
                subtotal: total,
              },
            ],
          },
        },
      });
      await prisma.route_sheet_detail.create({
        data: {
          route_sheet_id: sheet.route_sheet_id,
          order_id: order.order_id,
          delivery_status: 'PENDING',
          sequence_number: index + 1,
        },
      });
    }
    await prisma.vehicle_route_inventory.createMany({
      data: [
        {
          route_sheet_id: sheet.route_sheet_id,
          product_id: bidon.product_id,
          initial_quantity: 50,
          current_quantity: 50,
          returned_quantity: 0,
        },
        {
          route_sheet_id: sheet.route_sheet_id,
          product_id: dispenser.product_id,
          initial_quantity: 5,
          current_quantity: 5,
          returned_quantity: 0,
        },
      ],
    });
  }

  console.log('\n✅ Datos de demostración de choferes listos\n');
  console.log(
    `  Chofer:        ${DRIVER_EMAIL} / ${DRIVER_PASSWORD}  (POST /api/auth/login)`,
  );
  console.log(
    '  Administración: el admin del seed general (ver prisma/seed.ts)',
  );
  console.log(
    `  Móvil:         ${vehicle.name} (${VEHICLE_CODE}), zona ${zone.name}`,
  );
  console.log(
    `  Hoja de hoy:   #${sheet.route_sheet_id} (${sheet.execution_status}), ${customers.length} paradas`,
  );
  console.log(`  Depósito:      ${DEPOT.lat}, ${DEPOT.lng}\n`);
  console.log('  Clientes:');
  for (const [i, c] of CUSTOMERS.entries()) {
    const where = c.point
      ? `${c.point.lat}, ${c.point.lng} (${c.source}, ${c.precision})`
      : 'sin ubicación';
    console.log(
      `    #${customers[i].person_id}  ${c.name.padEnd(36)} ${where}`,
    );
  }
  console.log('\n  Para probar:');
  console.log(
    '    - Administración: GET /api/persons/locations/pending y PATCH /api/persons/{id}/location',
  );
  console.log(
    '    - Chofer: GET /api/driver/route-sheets → iniciar la hoja → confirmar entregas con "location"',
  );
  console.log(
    '    - Pedido extra: crear un pedido para hoy a un cliente de la zona Centro (POST /api/orders)',
  );
  console.log(
    '    - Volver a empezar: npm run seed:demo-choferes -- --reset\n',
  );
}

main()
  .catch((error) => {
    console.error('❌', error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
