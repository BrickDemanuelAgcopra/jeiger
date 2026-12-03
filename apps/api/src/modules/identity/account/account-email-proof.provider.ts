/** `ACCOUNT_EMAIL_PROOF`, answered from `users`. See the port. */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull } from 'typeorm';

import { BlindIndex } from '../crypto/blind-index.js';
import { User } from '../entities/user.entity.js';
import type { AccountEmailProofPort } from './account-email-proof.port.js';

@Injectable()
export class AccountEmailProofProvider implements AccountEmailProofPort {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly blindIndex: BlindIndex,
  ) {}

  async isVerifiedEmailOf(userId: string, email: string): Promise<boolean> {
    const row = await this.dataSource.getRepository(User).findOne({
      where: { id: userId, status: 'active', deletedAt: IsNull() },
    });
    if (row === null || row.emailVerifiedAt === null || row.emailIndex === null) return false;
    return BlindIndex.equals(row.emailIndex, this.blindIndex.forEmail(email.trim()));
  }
}
