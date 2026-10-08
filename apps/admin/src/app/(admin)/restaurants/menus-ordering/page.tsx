/**
 * Restaurants ▸ Menus/Ordering (`RST-3`; feature map §22 row 5, Super Admin
 * column "Menu Vision settings, ordering integration registry"; §39's food
 * ordering commission; P98c · TASK-098c over P98a's API, ADR-132).
 *
 * ## Explained, then edited through the editors that own it
 *
 * A menu, a dish and an ordering link each belong to one restaurant, managed by
 * its team with `permission.menu.manage`, and no admin read of any of them
 * exists — an operator decides the platform's rules, not a restaurant's prices.
 * Those rules are five config rows (Menu Vision's three, the registry's two),
 * edited below through the one config editor. Every figure on the page is the
 * effective answer from `GET /admin/restaurant/rules`, and the providers a
 * restaurant may link are **`OrderingRegistry.catalogue()`** — configured *and*
 * registered in code — so a key typed into `ordering.providers` that no adapter
 * implements is shown as offered to nobody rather than as an integration.
 *
 * The `menu_vision` flag and grant are listed on AI ▸ Vision, whose console
 * owns every vision caller's switches; this page names them and links there.
 */

import type { Metadata } from 'next';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, Facts, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/operator';
import { RESTAURANT_CONSOLES } from '@/lib/restaurant-consoles';
import { listConfig } from '@/lib/server/config';
import { restaurantRules } from '@/lib/server/restaurant';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Menus/Ordering' };

export default async function MenusOrderingPage(): Promise<React.JSX.Element> {
  const [session, rules, settings] = await Promise.all([
    currentSession(),
    restaurantRules(),
    listConfig(),
  ]);

  const menus = rules.ok ? rules.data.menus : undefined;
  const offered = new Set(menus?.availableProviders.map((provider) => provider.key));
  const unregistered = menus?.configuredProviders.filter((key) => !offered.has(key)) ?? [];

  return (
    <>
      <PageHeader
        title="Menus/Ordering"
        description="Restaurant menus, Menu Vision's reading of a photographed menu, and the delivery, takeout and catering providers a restaurant may link. Rules only — every menu, price and link belongs to its restaurant."
      />

      <Panel title="Who has it">
        {rules.ok && menus !== undefined ? (
          <div className="space-y-3 text-sm text-foreground-muted" data-testid="menus-who">
            <p>
              A restaurant&rsquo;s team manages its menus and ordering links with{' '}
              <Key>{menus.permission}</Key> (Owner, Manager and Restaurant Host), inside the{' '}
              <Key>{rules.data.flagKey}</Key> flag (
              <EditorLink href="/system/feature-flags">Feature Flags</EditorLink>). No plan sells a
              menu or online ordering, so neither has a feature key (PRD §12 q886). A restaurant
              keeps at most {menus.limits.menus} menus, {menus.limits.sections} sections and{' '}
              {menus.limits.items} dishes.
            </p>
            <p>
              <strong className="text-foreground">Menu Vision</strong> alone is sold: an import asks{' '}
              <Key>{menus.featureKey}</Key> of the restaurant <strong>owner&rsquo;s</strong> plan (
              <EditorLink href="/subscriptions/entitlements">
                Subscriptions ▸ Entitlements
              </EditorLink>
              ) and its flag (listed on <EditorLink href="/ai/vision">AI ▸ Vision</EditorLink>).
              Applying or discarding a draft already read is never gated. The photograph it reads is
              one already in the listing&rsquo;s gallery, and adding one asks{' '}
              <Key>permission.business.edit</Key>, which a Restaurant Host lacks (PRD §12 q889).
            </p>
            <p>
              A dish&rsquo;s dietary marks are the active attributes of the <Key>dietary</Key> group
              (
              <EditorLink href="/businesses/categories-services-amenities-attributes">
                Businesses ▸ Attributes
              </EditorLink>
              ); a fresh deployment catalogues none, so no dish can carry one until an administrator
              writes them, and a retired mark disappears from every guest&rsquo;s menu (PRD §12
              q885).
            </p>
          </div>
        ) : (
          <ReadNotice reason={rules.ok ? 'unavailable' : rules.reason} />
        )}
      </Panel>

      <Panel
        title="Menu Vision"
        description="A photographed menu read into a draft a person reviews before anything is published."
      >
        {menus !== undefined ? (
          <>
            <Facts
              items={[
                [
                  'Prompt',
                  <EditorLink
                    key="prompt"
                    href={`/ai/models-prompts/${encodeURIComponent(menus.visionPromptKey)}`}
                  >
                    {menus.visionPromptKey}
                  </EditorLink>,
                ],
                ['Waits for the model', `${menus.visionTimeoutMs.toLocaleString('en')} ms`],
                [
                  'The model is shown',
                  `a derived copy at most ${menus.visionImage.maxWidth.toLocaleString('en')} px wide and ${menus.visionImage.maxBytes.toLocaleString('en')} bytes`,
                ],
              ]}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              The prompt <strong>ships unregistered</strong>: until somebody writes it, every import
              is refused before a photograph leaves JEIGER and nothing is stored (PRD §12 q883). The
              model is never shown the original, which still carries its EXIF. Prices are read as
              printed and parsed by JEIGER in the menu&rsquo;s currency — a range or an unreadable
              price becomes &ldquo;no price&rdquo; for the reviewer to fill, never a number the
              model chose.
            </p>
          </>
        ) : (
          <ReadNotice reason={rules.ok ? 'unavailable' : rules.reason} />
        )}
      </Panel>

      <Panel
        title="Ordering integrations"
        description="Which providers a restaurant may link for delivery, takeout or catering."
      >
        {menus !== undefined ? (
          <>
            <table className="w-full text-left text-sm" data-testid="ordering-providers">
              <caption className="sr-only">Providers a restaurant may link</caption>
              <thead className="text-foreground-muted">
                <tr>
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    Provider
                  </th>
                  <th scope="col" className="py-1.5 pr-4 font-medium">
                    Modes
                  </th>
                  <th scope="col" className="py-1.5 font-medium">
                    Reports orders back
                  </th>
                </tr>
              </thead>
              <tbody>
                {menus.availableProviders.map((provider) => (
                  <tr key={provider.key} className="border-t border-border">
                    <td className="py-1.5 pr-4 font-mono">{provider.key}</td>
                    <td className="py-1.5 pr-4">{provider.modes.join(', ')}</td>
                    <td className="py-1.5">
                      {provider.reportsOrders ? 'Yes — can earn a commission' : 'No'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {menus.availableProviders.length === 0 ? (
              <p className="pt-2 text-sm text-foreground-muted">
                None: no restaurant may link a provider, and no listing draws an Order button.
              </p>
            ) : null}
            {unregistered.length > 0 ? (
              <p className="pt-2 text-sm text-foreground-muted" data-testid="ordering-unregistered">
                Configured but implemented by no adapter, so offered to nobody:{' '}
                {unregistered.map((key, index) => (
                  <span key={key}>
                    {index > 0 ? ', ' : null}
                    <Key>{key}</Key>
                  </span>
                ))}
                .
              </p>
            ) : null}
            <p className="pt-3 text-sm text-foreground-muted">
              <Key>direct</Key> — the restaurant&rsquo;s own https ordering page — is the only
              adapter that ships; it reports nothing back, so it earns nothing. Which delivery,
              takeout and catering providers JEIGER integrates, and under what contract, is PRD §12
              q883. A link to a provider taken off this list stays on the restaurant&rsquo;s
              dashboard marked unavailable and disappears from its listing.
            </p>
            <p className="pt-3 text-sm text-foreground-muted">
              <strong className="text-foreground">The Order button</strong> renders on a listing
              that offers at least one of these links, and needs no account; a tap records the
              listing, link, provider, mode and the surface it came from, and{' '}
              <strong>never who tapped</strong> (PRD §12 q887).
            </p>
          </>
        ) : (
          <ReadNotice reason={rules.ok ? 'unavailable' : rules.reason} />
        )}
      </Panel>

      <Panel
        title="Commission"
        description="What JEIGER earns when a provider reports an order that came from an Order tap."
      >
        {menus !== undefined ? (
          <>
            <Facts
              items={[
                [
                  'Stream',
                  <EditorLink key="stream" href="/monetization/revenue-streams">
                    {menus.feeStream}
                  </EditorLink>,
                ],
                ['An order still counts', `${menus.attributionWindowHours} hours after the tap`],
              ]}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              A reported order credited to a referral is one <Key>order</Key> transaction, priced by
              the <Key>{menus.feeStream}</Key> fee row for the restaurant&rsquo;s country and
              recorded <strong>pending</strong> — no part of GMV, because JEIGER took no money for
              the food (PRD §12 q882). The provider&rsquo;s statement, recorded on
              Partnerships/Affiliates ▸ Ordering statements, settles or fails each claim once;
              invoicing the provider is off-platform (PRD §12 q1159). A cancelled order cancels its
              pending row, and a partial refund is not modelled (PRD §12 q888). The window is a
              working default; a provider&rsquo;s contract usually fixes one (PRD §12 q884).
            </p>
          </>
        ) : (
          <ReadNotice reason={rules.ok ? 'unavailable' : rules.reason} />
        )}
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={RESTAURANT_CONSOLES['menus-ordering'].keys}
        emptyMessage="The menu and ordering rows are not in the catalogue this API serves."
      />
    </>
  );
}
