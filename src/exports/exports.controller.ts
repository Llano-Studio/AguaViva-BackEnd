import { Controller, Get, StreamableFile } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Auth } from '../auth/decorators/auth.decorator';
import { nowLocalYMD } from '../common/utils/date.utils';
import { ExportsService } from './exports.service';

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@ApiTags('Exportaciones')
@ApiBearerAuth()
@Controller('exports')
export class ExportsController {
  constructor(private readonly exportsService: ExportsService) {}

  @Get('clients')
  @Auth(Role.ADMINISTRATIVE, Role.SUPERADMIN, Role.BOSSADMINISTRATIVE)
  @ApiOperation({
    summary: 'Descargar Excel de clientes',
    description:
      'Clientes activos con código, nombre, dirección, lista de precios asociada (por contratos vigentes; sin contrato, la lista general) y abonos activos con su precio y día de cobro.',
  })
  @ApiProduces(XLSX_MIME)
  @ApiResponse({ status: 200, description: 'Archivo .xlsx' })
  async exportClients(): Promise<StreamableFile> {
    const buffer = await this.exportsService.buildClientsWorkbook();
    return this.toFile(buffer, `clientes_${nowLocalYMD()}.xlsx`);
  }

  @Get('price-lists')
  @Auth(Role.ADMINISTRATIVE, Role.SUPERADMIN, Role.BOSSADMINISTRATIVE)
  @ApiOperation({
    summary: 'Descargar Excel de listas de precios',
    description:
      'Hoja "Listas de Precios": una fila por producto y una columna por lista activa con su precio. Hoja "Abonos": planes de abono activos con precio y productos incluidos.',
  })
  @ApiProduces(XLSX_MIME)
  @ApiResponse({ status: 200, description: 'Archivo .xlsx' })
  async exportPriceLists(): Promise<StreamableFile> {
    const buffer = await this.exportsService.buildPriceListsWorkbook();
    return this.toFile(buffer, `listas_de_precios_${nowLocalYMD()}.xlsx`);
  }

  private toFile(buffer: Buffer, filename: string): StreamableFile {
    return new StreamableFile(buffer, {
      type: XLSX_MIME,
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }
}
