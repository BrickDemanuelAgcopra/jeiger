- [ ] TASK-295 · BIZ-12 · **Permits patterned on Shopee (D).** PDD §8.15 D, PRD §12 q1500, research §7. Tables: `product_type_permits`, `business_permits` (FDA LTO, Mayor's permit) and `product_permits` (FDA CPR, FDA CPN, NMIS, DTI PS/ICC, NTC). Each permit carries a number, an expiry date and proof files. Its review runs `reviewing → approved | rejected`, and the business may cancel one. The dashboard uploads permits, and the admin console reviews them. Publishing is refused while a required permit is not approved or has expired (`permit_required`). A daily job moves a product with an expired permit back to `draft` and notifies the business. Shoppers see the permit kind and number, never the proof.
- **Seeded rules:**
  - Canned fish and packaged prepared food: seller FDA LTO and product FDA CPR.
  - Hair care, bath and body: seller FDA LTO and product FDA CPN.
  - Fresh meat: NMIS.
  - Tires: DTI PS/ICC.
  - Smartphones: NTC, not required (Shopee prohibits unregistered phones but shows no listing field; q1500).
  - Fresh fruit, dresses, services: none.
- **Acceptance:** sardines cannot be published without an approved CPR. An expired CPR moves the product to draft. A proof file is never shown on the public page. CI is green.

Part: Part G
