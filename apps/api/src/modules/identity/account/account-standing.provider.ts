/** `ACCOUNT_STANDING`, answered from `users`. See the port. */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull } from 'typeorm';

import { User } from '../entities/user.entity.js';
import type { AccountStandingPort } from './account-standing.port.js';

@Injectable()
export class AccountStandingProvider implements AccountStandingPort {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  isActive(userId: string): Promise<boolean> {
    return this.dataSource.getRepository(User).exists({
      where: { id: userId, status: 'active', deletedAt: IsNull() },
    });
  }
}
