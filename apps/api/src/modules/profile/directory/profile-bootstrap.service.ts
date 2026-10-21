import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { NEW_ACCOUNT_PROFILE_PRIVACY } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { Profile } from '../entities/profile.entity.js';
import type { ProfileBootstrapPort } from './profile-bootstrap.port.js';

/** `PROFILE_BOOTSTRAP`. See `profile-bootstrap.port.ts`. */
@Injectable()
export class ProfileBootstrapService implements ProfileBootstrapPort {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async createFor(userId: string, displayName: string | null): Promise<void> {
    const name = displayName === null || displayName.trim().length === 0 ? null : displayName;
    await this.dataSource
      .getRepository(Profile)
      .createQueryBuilder()
      .insert()
      .into(Profile)
      .values({ userId, displayName: name, privacy: { ...NEW_ACCOUNT_PROFILE_PRIVACY } })
      .orIgnore()
      .execute();
  }
}
