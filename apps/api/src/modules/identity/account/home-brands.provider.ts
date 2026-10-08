/** `HOME_BRANDS`, answered from `users.home_brand_id`. See the port. */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import type { HomeBrandsPort } from './home-brands.port.js';

@Injectable()
export class HomeBrandsProvider implements HomeBrandsPort {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async homeBrandOf(userId: string): Promise<string | null> {
    const rows: { home_brand_id: string | null }[] = await this.dataSource.query(
      `SELECT home_brand_id FROM users WHERE id = $1`,
      [userId],
    );
    return rows[0]?.home_brand_id ?? null;
  }
}
