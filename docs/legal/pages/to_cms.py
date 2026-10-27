"""Markdown (# title, ##-#### headings, paragraphs, flat - / 1. lists) -> CMS legal body JSON, with the schema's limits checked."""
import json, re, sys

def plain(t):
    return re.sub(r'\*\*(.+?)\*\*', r'\1', t).strip()

def convert(path, seo_description):
    lines = open(path, encoding='utf-8').read().splitlines()
    title = None; blocks = []; para = []; items = None; ordered = False; errors = []
    def flush():
        nonlocal para, items
        if para: blocks.append({'type': 'paragraph', 'text': plain(' '.join(para))}); para = []
        if items is not None: blocks.append({'type': 'list', 'ordered': ordered, 'items': [plain(i) for i in items]}); items = None
    for raw in lines:
        line = raw.rstrip()
        if line.startswith('  '): errors.append('nested list: ' + line[:60])
        m = re.match(r'^(#{1,4}) (.+)$', line)
        if m:
            flush()
            if len(m.group(1)) == 1: title = plain(m.group(2))
            else: blocks.append({'type': 'heading', 'level': len(m.group(1)), 'text': plain(m.group(2))})
            continue
        m = re.match(r'^(- |\d+\. )(.+)$', line)
        if m:
            if para: flush()
            if items is None: items = []; ordered = m.group(1) != '- '
            items.append(m.group(2)); continue
        if not line: flush(); continue
        if items is not None: flush()
        para.append(line)
    flush()
    for b in blocks:
        if b['type'] == 'heading' and len(b['text']) > 300: errors.append('heading > 300')
        if b['type'] == 'paragraph' and len(b['text']) > 10_000: errors.append('paragraph > 10000')
        if b['type'] == 'list':
            if len(b['items']) > 100: errors.append('list > 100 items')
            errors += ['list item > 2000: ' + i[:50] for i in b['items'] if len(i) > 2000]
    if len(blocks) > 300: errors.append(f'{len(blocks)} blocks > 300')
    if not title or len(title) > 200: errors.append('title missing or > 200')
    if '**' in json.dumps(blocks): errors.append('stray ** left')
    body = {'locales': {'en': {'title': title, 'blocks': blocks, 'seo': {'title': None, 'description': seo_description}, 'changeSummary': None}}, 'requiresAcceptance': True}
    return body, errors

le, le_err = convert('LAW-ENFORCEMENT-GUIDELINES.md', 'How law enforcement and government authorities can request information about JEIGER users, and how Jeiger LLC responds.')
loc = le['locales']['en']
page = {'kind': 'help', 'locales': {'en': {'title': loc['title'], 'summary': 'Guidelines for law enforcement requests to Jeiger LLC.', 'blocks': loc['blocks'], 'seo': loc['seo']}}, 'ogMediaId': None, 'noindex': False}
json.dump(page, open('law-enforcement.page.cms.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(f"LAW-ENFORCEMENT-GUIDELINES.md: {len(loc['blocks'])} blocks (CMS page, kind help, slug law-enforcement), errors: {le_err or 'none'}")

for src, out, desc in [
    ('PRIVACY-POLICY.md', 'privacy.cms.json', 'What personal information JEIGER collects, why, who it is shared with, how long it is kept, and your choices and rights.'),
    ('TERMS-OF-SERVICE.md', 'terms.cms.json', 'The terms for using JEIGER: accounts, events, dating, reviews, payments, cost sharing, content and disputes.'),
]:
    body, errors = convert(src, desc)
    json.dump(body, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
    b = body['locales']['en']['blocks']
    print(f"{src}: {len(b)} blocks, longest paragraph {max((len(x['text']) for x in b if x['type']=='paragraph'), default=0)}, "
          f"longest list item {max((len(i) for x in b if x['type']=='list' for i in x['items']), default=0)}, "
          f"words {sum(len(open(src,encoding='utf-8').read().split()) for _ in [0])}, errors: {errors or 'none'}")
