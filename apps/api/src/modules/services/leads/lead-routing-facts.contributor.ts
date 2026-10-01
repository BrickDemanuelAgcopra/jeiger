/**
 * `service_lead` facts for an organization's lead routing (P101b · `ADS-3`;
 * ADR-142 §1): the project's category path and the customer's point, which
 * the project stores already rounded (P80). The routing engine may not read
 * `service_leads`, so this module registers what a rule may ask.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { LeadRoutingFactsRegistry } from '../../business/organizations/routing/lead-routing-facts.registry.js';
import { ServicesStore } from '../services.store.js';

@Injectable()
export class ServiceLeadRoutingFacts implements OnModuleInit {
  constructor(
    private readonly registry: LeadRoutingFactsRegistry,
    private readonly store: ServicesStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      source: 'service_lead',
      factsOf: async (leadId) => {
        const facts = await this.store.leadRoutingFacts(leadId);
        return facts === null
          ? null
          : {
              businessId: facts.businessId,
              categoryPath: facts.categoryPath,
              point: { latitude: facts.latitude, longitude: facts.longitude },
            };
      },
    });
  }
}
