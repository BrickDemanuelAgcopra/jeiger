/**
 * TeXML, Telnyx's TwiML-compatible call markup (TASK-111, ADR-175 §4–5), built
 * by hand because there is no SDK builder for it.
 *
 * Every attribute value and every text node goes through {@link escapeXml}: the
 * text reaching a call is an administrator's template or a model's reply, and
 * five replacements are what stop either from adding a `<Dial>` to the flow.
 * Attribute names are this file's callers' literals, never input.
 */

/** XML-escape, so a rendered string cannot add elements or attributes. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');
}

export type TexmlAttributes = Readonly<Record<string, string | number | boolean | undefined>>;

/** One element: attributes in the given order, `undefined` ones left out; children are markup. */
export function texmlElement(
  name: string,
  attributes: TexmlAttributes = {},
  children: string | readonly string[] | undefined = undefined,
): string {
  const attrs = Object.entries(attributes)
    .filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined)
    .map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`)
    .join('');
  const inner =
    children === undefined
      ? undefined
      : typeof children === 'string'
        ? children
        : children.join('');
  return inner === undefined || inner.length === 0
    ? `<${name}${attrs}/>`
    : `<${name}${attrs}>${inner}</${name}>`;
}

/** A text node, escaped. */
export function texmlText(value: string): string {
  return escapeXml(value);
}

/** The document: the declaration and `<Response>` around the verbs. */
export function texmlDocument(verbs: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${verbs.join('')}</Response>`;
}
