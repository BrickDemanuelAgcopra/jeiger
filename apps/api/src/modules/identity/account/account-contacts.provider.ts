/** `ACCOUNT_CONTACTS`, answered from `users`. See the port. */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';

import { User } from '../entities/user.entity.js';
import { UserStore } from '../user-store.service.js';
import type { AccountContact, AccountContactsPort } from './account-contacts.port.js';

@Injectable()
export class AccountContactsProvider implements AccountContactsPort {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly users: UserStore,
  ) {}

  async verifiedContactsOf(
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, AccountContact>> {
    const ids = [...new Set(userIds)];
    const contacts = new Map<string, AccountContact>();
    if (ids.length === 0) return contacts;
    const rows = await this.dataSource.getRepository(User).find({
      where: { id: In(ids), status: 'active' },
    });
    for (const row of rows) {
      // Verified, or nothing: an address nobody proved is one somebody else may own.
      if (row.emailVerifiedAt === null || row.deletedAt !== null) continue;
      const email = this.users.emailOf(row);
      if (email === null) continue;
      contacts.set(row.id, { email, locale: row.locale });
    }
    return contacts;
  }
}
