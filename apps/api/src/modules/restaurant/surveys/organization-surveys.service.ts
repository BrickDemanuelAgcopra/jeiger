/**
 * §27 row 1's "multi-location … surveys" (P101b · `ADS-3`; ADR-142 §4): an
 * enterprise organization's guest-survey figures, each active location's and
 * every location's together.
 *
 * Nothing new is stored: the figures are P85d's, recomputed from the answers
 * inside `survey.summary_window_days` by the same `summariseSurveys`, per
 * location under its market's template and for all of them under
 * `organizationSurveyTemplate` (the aspects and NPS any market asks; custom
 * questions only per location). A location whose market has surveys switched
 * off is listed `available: false` with no figures, and its answers are not
 * counted — the gate the single venue's dashboard asks. The locations come
 * from the business module's port; this module may not read
 * `organization_locations`. No written summary: P85d's is one venue's prose
 * and a paragraph across locations is a model call nobody configured (q969).
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  organizationSurveyTemplate,
  summariseSurveys,
  surveyFiguresToWire,
  type GuestSurveyTemplate,
  type OrganizationSurveyDashboard,
  type OrganizationSurveyLocation,
  type SurveyResponseFacts,
} from '@jeiger/contracts';

import {
  ORGANIZATION_LOCATIONS,
  type OrganizationLocationsPort,
} from '../../business/organizations/organization-locations.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { SurveyService, factsOf } from './survey.service.js';
import { SurveyStore } from './survey.store.js';

const MS_PER_DAY = 86_400_000;
/** Answers read per location — `dashboardFor`'s bound. */
const FIGURE_LIMIT = 2_000;

@Injectable()
export class OrganizationSurveysService {
  constructor(
    private readonly surveys: SurveyService,
    private readonly store: SurveyStore,
    private readonly capabilities: RestaurantCapabilities,
    private readonly config: ConfigStore,
    @Inject(ORGANIZATION_LOCATIONS) private readonly organizations: OrganizationLocationsPort,
  ) {}

  async dashboardFor(
    organizationId: string,
    now = new Date(),
  ): Promise<OrganizationSurveyDashboard> {
    const [windowDays, locations] = await Promise.all([
      this.config.get('survey.summary_window_days'),
      this.organizations.activeLocationsOf(organizationId),
    ]);
    const since = new Date(now.getTime() - windowDays * MS_PER_DAY);

    const read = await Promise.all(
      locations.map(async (location) => {
        if (!(await this.surveys.availableFor(location.businessId))) {
          return { location, template: null, responses: [], sent: 0 };
        }
        const facts = await this.capabilities.facts(location.businessId);
        const [template, rows, sent] = await Promise.all([
          this.surveys.templateFor(facts?.country ?? null),
          this.store.answeredSince(location.businessId, since, FIGURE_LIMIT),
          this.store.sentSince(location.businessId, since),
        ]);
        return { location, template, responses: rows.map(factsOf), sent };
      }),
    );

    const templates: GuestSurveyTemplate[] = [];
    const responses: SurveyResponseFacts[] = [];
    let sent = 0;
    const items: OrganizationSurveyLocation[] = read.map((entry) => {
      if (entry.template !== null) {
        templates.push(entry.template);
        responses.push(...entry.responses);
        sent += entry.sent;
      }
      return {
        businessId: entry.location.businessId,
        businessName: entry.location.name,
        storeCode: entry.location.storeCode,
        available: entry.template !== null,
        sent: entry.sent,
        figures:
          entry.template === null
            ? null
            : surveyFiguresToWire(summariseSurveys(entry.template, entry.responses)),
      };
    });
    const template = organizationSurveyTemplate(templates);
    return {
      windowDays,
      sent,
      figures: surveyFiguresToWire(summariseSurveys(template, responses)),
      template,
      locations: items,
    };
  }
}
