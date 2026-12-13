- [ ] TASK-293 · BIZ-12 · **Unit price (B).** PDD §8.15 B, PRD §12 q1500. Products get `unit_measure_value`/`_unit` and `unit_base_value`/`_unit` (mg/g/kg, ml/cl/l, ct; one unit family). The pure `unitPriceMinor` rounds half up. The dashboard asks "Contains" and "Price per". The web and phone product pages and the cards show "₱24.19 / 100 g". Fruit is sold per kg (measure and base 1 kg).
- **Acceptance:** sardines 155 g at ₱37.50 show ₱24.19 / 100 g. Mixing families (g with ml) is refused. Unit tests cover the rounding. CI is green.

Part: Part G
