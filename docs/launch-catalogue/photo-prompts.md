# Launch catalogue — photo prompts (TASK-117a)

New York City, prices in USD. Fourteen fictional merchants, 47 products, 75 photos (eight
shops at TASK-117a; six venues and courts at TASK-249).
The seed command reads the photos by the **file names** below, so keep them exactly.

## How to generate

1. Prepend the **style block** to every prompt.
2. Generate at the **aspect ratio** given. The short side should be at least 1024 px and the
   long side no more than 4096 px (the upload limit is `media.max_image_dimension` = 4096).
3. Save as PNG or JPG under one folder, keeping the sub-folders:
   ```
   jeiger-launch-photos/
     businesses/<file>.png
     products/<file>.png
   ```
   Keep the folder **outside the repo** (for example `C:\dev\jeiger-launch-photos`). The seed
   command takes its path, re-encodes every photo to WebP and strips metadata on upload.
4. Reject any image that has **readable text, a logo, a brand name, a real landmark in focus,
   or a recognisable face**. Regenerate it rather than editing it.

### Style block (prepend to every prompt)

> Photorealistic lifestyle photograph for a Pinterest-style shopping feed. Natural window
> light, soft shadows, shallow depth of field, warm neutral tones, editorial and uncluttered.
> Shot on a full-frame camera, 50mm lens. No text, no letters, no logos, no brand names, no
> watermarks, no signage that can be read. No faces; hands are fine.

## The catalogue

| Category              | Subcategories                     |
| --------------------- | --------------------------------- |
| Food & Drink          | Bakeries · Restaurants · Desserts |
| Coffee & Tea          | Coffee shops · Tea houses         |
| Flowers & Gifts       | Florists · Gift shops             |
| Arts & Experiences    | Workshops & classes · Galleries   |
| Fashion & Accessories | Jewelry · Vintage clothing        |

| Merchant (fictional)     | Subcategory         | Neighbourhood              |
| ------------------------ | ------------------- | -------------------------- |
| Larkspur & Rye Bakehouse | Bakeries            | Carroll Gardens, Brooklyn  |
| Ninth Lantern Coffee     | Coffee shops        | East Village, Manhattan    |
| Mossgate Florals         | Florists            | West Village, Manhattan    |
| Kilnworks Clay Studio    | Workshops & classes | Greenpoint, Brooklyn       |
| Velvet Tern Jewelry      | Jewelry             | SoHo, Manhattan            |
| Wren & Cinder Kitchen    | Restaurants         | Lower East Side, Manhattan |
| Paper Kite Gelato        | Desserts            | Astoria, Queens            |
| Second Reel Vintage      | Vintage clothing    | Williamsburg, Brooklyn     |

Before the prod run, each name is searched to confirm no real New York business uses it.

## Business photos (16) — `businesses/`

| File                                     | Ratio | Prompt                                                                                                                                                                                         |
| ---------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `larkspur-rye-bakehouse--storefront.png` | 3:2   | A small brownstone-level bakery storefront on a leafy Brooklyn street in the morning, large window showing loaves on wooden shelves, green awning with no lettering, a bicycle leaning nearby. |
| `larkspur-rye-bakehouse--interior.png`   | 4:3   | Inside a cosy artisan bakery: marble counter, rows of crusty sourdough loaves on linen-lined racks, flour dust in the morning light, a baker's hands shaping dough in the foreground.          |
| `ninth-lantern-coffee--storefront.png`   | 3:2   | A narrow East Village coffee shop front with a black-painted façade, warm light spilling from a tall window, a small wooden bench outside, early evening.                                      |
| `ninth-lantern-coffee--interior.png`     | 4:3   | Minimal coffee bar with a matte espresso machine, glass pour-over drippers on a wooden bar, hanging paper lanterns glowing softly, plants on a shelf.                                          |
| `mossgate-florals--storefront.png`       | 3:2   | A West Village flower shop front overflowing with buckets of tulips, ranunculus and eucalyptus on the sidewalk, ivy on the brick wall, soft afternoon light.                                   |
| `mossgate-florals--interior.png`         | 4:3   | Inside a romantic florist studio: a long wooden worktable with stems, ribbons and shears, dried flowers hanging from the ceiling, moss-green walls.                                            |
| `kilnworks-clay-studio--storefront.png`  | 3:2   | A converted warehouse ceramics studio entrance in Greenpoint, large steel-framed windows, shelves of glazed pots visible inside, overcast daylight.                                            |
| `kilnworks-clay-studio--interior.png`    | 4:3   | Pottery studio with a row of potter's wheels, shelves of drying bisqueware, clay-dusted aprons on hooks, two pairs of hands centring clay on a wheel.                                          |
| `velvet-tern-jewelry--storefront.png`    | 3:2   | An elegant SoHo boutique front with a cast-iron façade, a single spotlit display window of delicate gold jewelry on velvet stands, dusk.                                                       |
| `velvet-tern-jewelry--interior.png`      | 4:3   | Jewelry boutique interior with glass cases, soft brass lighting, deep teal velvet trays holding rings and earrings, a mirror on a marble stand.                                                |
| `wren-cinder-kitchen--storefront.png`    | 3:2   | A Lower East Side restaurant front at night, candlelit tables visible through a large window, warm glow from an open kitchen, wet pavement reflecting the light.                               |
| `wren-cinder-kitchen--interior.png`      | 4:3   | Intimate restaurant dining room with a wood-fired oven glowing in the open kitchen, small tables set for two with candles and linen napkins.                                                   |
| `paper-kite-gelato--storefront.png`      | 3:2   | A cheerful Astoria gelato shop front with a pastel mint façade, striped awning with no lettering, a paper kite decoration in the window, sunny afternoon.                                      |
| `paper-kite-gelato--interior.png`        | 4:3   | Gelato counter with rows of colourful gelato pans topped with fruit and nuts, cones stacked in a holder, terrazzo counter, bright clean light.                                                 |
| `second-reel-vintage--storefront.png`    | 3:2   | A Williamsburg vintage clothing shop front with a racked display of suede and denim jackets on the sidewalk, red brick wall, late golden-hour sun.                                             |
| `second-reel-vintage--interior.png`      | 4:3   | Vintage boutique interior with curated rails of 1970s jackets and silk scarves, a worn leather armchair, warm lamp light, wooden floor.                                                        |

## Product photos (32) — `products/`

Ratios are mixed on purpose so the masonry reads like a Pinterest board.

### Larkspur & Rye Bakehouse

| File                                                 | Ratio | Price  | Prompt                                                                                                                        |
| ---------------------------------------------------- | ----- | ------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `larkspur-rye-bakehouse--sourdough-country-loaf.png` | 4:5   | $9.00  | A round crusty sourdough country loaf with a deep ear and flour-dusted scoring, on a linen cloth on a rustic wooden board.    |
| `larkspur-rye-bakehouse--cardamom-morning-bun.png`   | 1:1   | $5.50  | Overhead shot of a glossy cardamom morning bun with sugar crystals, on a small speckled ceramic plate beside a cup of coffee. |
| `larkspur-rye-bakehouse--seasonal-fruit-galette.png` | 3:4   | $32.00 | A rustic plum and blackberry galette with a golden flaky crust, one slice cut out, on parchment on a marble counter.          |
| `larkspur-rye-bakehouse--chocolate-babka.png`        | 2:3   | $16.00 | A sliced chocolate babka loaf showing dark swirled layers, on a wooden cutting board, crumbs scattered, soft side light.      |

### Ninth Lantern Coffee

| File                                                 | Ratio | Price  | Prompt                                                                                                               |
| ---------------------------------------------------- | ----- | ------ | -------------------------------------------------------------------------------------------------------------------- |
| `ninth-lantern-coffee--single-origin-pour-over.png`  | 2:3   | $6.00  | Hands pouring hot water from a gooseneck kettle into a glass pour-over dripper, steam rising, dark moody background. |
| `ninth-lantern-coffee--oat-cortado.png`              | 4:5   | $5.00  | A cortado with delicate latte art in a small glass on a wooden bar, warm lantern light behind.                       |
| `ninth-lantern-coffee--ethiopia-whole-bean-12oz.png` | 3:4   | $22.00 | A plain kraft-paper coffee bag with no label text, whole roasted beans spilling onto a slate surface.                |
| `ninth-lantern-coffee--ceramic-pour-over-set.png`    | 1:1   | $48.00 | A matte white ceramic pour-over dripper and matching carafe set with two small cups, on a light oak table, minimal.  |

### Mossgate Florals

| File                                         | Ratio | Price   | Prompt                                                                                                                                         |
| -------------------------------------------- | ----- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `mossgate-florals--garden-style-bouquet.png` | 9:16  | $85.00  | A loose garden-style bouquet of peach roses, ranunculus and trailing greenery, wrapped in plain kraft paper, held against a soft plaster wall. |
| `mossgate-florals--ranunculus-bunch.png`     | 4:5   | $28.00  | A bunch of blush-pink ranunculus in a clear glass jar of water, petals catching window light.                                                  |
| `mossgate-florals--dried-flower-wreath.png`  | 1:1   | $120.00 | A dried flower wreath of pampas, lavender and strawflowers hanging on a white-painted wooden door.                                             |
| `mossgate-florals--bud-vase-trio.png`        | 3:4   | $45.00  | Three small amber and clear glass bud vases with single stems of sweet pea and cosmos on a windowsill.                                         |

### Kilnworks Clay Studio

| File                                                | Ratio | Price   | Prompt                                                                                                             |
| --------------------------------------------------- | ----- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| `kilnworks-clay-studio--wheel-class-for-two.png`    | 4:5   | $140.00 | Two pairs of hands together shaping a clay bowl on a spinning potter's wheel, wet clay texture, warm studio light. |
| `kilnworks-clay-studio--speckled-mug.png`           | 1:1   | $38.00  | A handmade speckled oatmeal-glaze stoneware mug with a thick handle, steam rising, on a linen napkin.              |
| `kilnworks-clay-studio--paint-your-own-plate.png`   | 3:4   | $45.00  | Overhead of a bisque plate being painted with blue glaze, brushes and small glaze pots around it on a work table.  |
| `kilnworks-clay-studio--stoneware-serving-bowl.png` | 2:3   | $72.00  | A large wide stoneware serving bowl with a sea-green drippy glaze, filled with lemons, on a wooden dining table.   |

### Velvet Tern Jewelry

| File                                                 | Ratio | Price   | Prompt                                                                                                         |
| ---------------------------------------------------- | ----- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `velvet-tern-jewelry--gold-vermeil-hoops.png`        | 4:5   | $68.00  | A pair of small chunky gold vermeil hoop earrings on a deep teal velvet tray, soft spotlight, macro detail.    |
| `velvet-tern-jewelry--freshwater-pearl-necklace.png` | 2:3   | $95.00  | A delicate freshwater pearl necklace draped over a small marble block, cream silk fabric behind.               |
| `velvet-tern-jewelry--stacking-rings-set.png`        | 1:1   | $54.00  | Three thin stacking rings in gold, rose gold and silver on a hand resting on linen, no face visible.           |
| `velvet-tern-jewelry--engraved-signet-ring.png`      | 3:4   | $140.00 | A gold signet ring with an abstract engraved pattern (no letters), on a small brass dish, dramatic side light. |

### Wren & Cinder Kitchen

| File                                                    | Ratio | Price   | Prompt                                                                                                               |
| ------------------------------------------------------- | ----- | ------- | -------------------------------------------------------------------------------------------------------------------- |
| `wren-cinder-kitchen--wood-fired-half-chicken.png`      | 4:5   | $34.00  | A wood-fired half chicken with charred lemon and herbs in a cast-iron pan on a dark wooden table, candlelight.       |
| `wren-cinder-kitchen--burrata-charred-peaches.png`      | 1:1   | $19.00  | Overhead of creamy burrata torn open with charred peach slices, basil and olive oil on a speckled ceramic plate.     |
| `wren-cinder-kitchen--tasting-menu-for-two.png`         | 2:3   | $180.00 | A candlelit table set for two with several small elegant tasting-menu plates and two glasses of red wine, no people. |
| `wren-cinder-kitchen--brown-butter-ricotta-gnocchi.png` | 3:4   | $27.00  | A bowl of ricotta gnocchi in brown butter with crispy sage leaves and shaved parmesan, fork resting on the rim.      |

### Paper Kite Gelato

| File                                          | Ratio | Price  | Prompt                                                                                                                      |
| --------------------------------------------- | ----- | ------ | --------------------------------------------------------------------------------------------------------------------------- |
| `paper-kite-gelato--pistachio-gelato-cup.png` | 3:4   | $7.00  | A paper cup of bright green pistachio gelato topped with crushed pistachios, a small wooden spoon, mint-green background.   |
| `paper-kite-gelato--affogato.png`             | 4:5   | $8.00  | Espresso being poured over a scoop of vanilla gelato in a small glass, mid-pour, on a terrazzo counter.                     |
| `paper-kite-gelato--gelato-pint.png`          | 2:3   | $14.00 | A plain unlabeled pint container of strawberry gelato with the lid off and a scoop taken out, fresh strawberries beside it. |
| `paper-kite-gelato--waffle-cone-trio.png`     | 1:1   | $11.00 | Three waffle cones with chocolate, mango and stracciatella gelato in a cone stand, bright sunny light.                      |

### Second Reel Vintage

| File                                             | Ratio | Price   | Prompt                                                                                                     |
| ------------------------------------------------ | ----- | ------- | ---------------------------------------------------------------------------------------------------------- |
| `second-reel-vintage--1970s-suede-jacket.png`    | 9:16  | $165.00 | A tan 1970s suede jacket with fringe on a wooden hanger against a red brick wall, golden-hour light.       |
| `second-reel-vintage--silk-scarf.png`            | 1:1   | $38.00  | A folded vintage silk scarf with an abstract floral pattern in burnt orange and teal, on a wooden dresser. |
| `second-reel-vintage--denim-chore-coat.png`      | 4:5   | $120.00 | A faded indigo denim chore coat laid flat on a light concrete floor, overhead, with worn brass buttons.    |
| `second-reel-vintage--leather-crossbody-bag.png` | 3:4   | $85.00  | A cognac leather crossbody bag with a worn patina, hanging from a chair back in a sunlit room.             |

## Business photos — venues and courts (12) — `businesses/`

TASK-249 (owner 2026-11-28). These are **Pexels stock photos** (free to use, no attribution
required), not generated ones; the description says what each must show, and
`CREDITS.txt` in the photos folder names each source photo. The same rejection rule applies:
no readable text, logo, brand, landmark in focus or recognisable face.

| File                                     | Ratio | Prompt                                                              |
| ---------------------------------------- | ----- | ------------------------------------------------------------------- |
| `brasswick-hall--storefront.png`         | 3:2   | The entrance or façade of an elegant historic loft building.        |
| `brasswick-hall--interior.png`           | 4:3   | A function room set up for an event.                                |
| `calloway-banquet-house--storefront.png` | 3:2   | A banquet hall exterior or entrance.                                |
| `calloway-banquet-house--interior.png`   | 4:3   | A banquet hall laid with round tables.                              |
| `skyhollow-rooftop--storefront.png`      | 3:2   | A rooftop terrace against a generic city skyline.                   |
| `skyhollow-rooftop--interior.png`        | 4:3   | Lounge seating on a rooftop terrace.                                |
| `ironpost-hoops--storefront.png`         | 3:2   | A brick warehouse gym exterior, or an outdoor court behind a fence. |
| `ironpost-hoops--interior.png`           | 4:3   | An indoor hardwood basketball court.                                |
| `netherby-tennis-club--storefront.png`   | 3:2   | Tennis courts behind a fence, seen from outside.                    |
| `netherby-tennis-club--interior.png`     | 4:3   | A tennis court seen from the baseline.                              |
| `dinkwell-pickleball--storefront.png`    | 3:2   | Outdoor pickleball courts, seen from outside.                       |
| `dinkwell-pickleball--interior.png`      | 4:3   | Pickleball courts with their nets up.                               |

## Product photos — venues and courts (15) — `products/`

| File                                                  | Ratio | Price    | Prompt                                                                  |
| ----------------------------------------------------- | ----- | -------- | ----------------------------------------------------------------------- |
| `brasswick-hall--lantern-room-evening.png`            | 4:3   | $1800.00 | A function room set for an evening reception, warm lights.              |
| `brasswick-hall--gallery-loft-day.png`                | 4:5   | $950.00  | A bright white-walled loft set for a workshop or launch.                |
| `brasswick-hall--private-dining-room.png`             | 1:1   | $600.00  | A private dining room, one long table set for twelve.                   |
| `calloway-banquet-house--grand-ballroom-wedding.png`  | 3:2   | $9500.00 | A ballroom dressed for a wedding reception, chandeliers.                |
| `calloway-banquet-house--garden-hall-celebration.png` | 4:5   | $2800.00 | A smaller hall with flowers and greenery, set for a party.              |
| `skyhollow-rooftop--sunset-terrace-hire.png`          | 4:5   | $1500.00 | A rooftop terrace at sunset under string lights.                        |
| `skyhollow-rooftop--rooftop-cabana-for-eight.png`     | 1:1   | $400.00  | A cabana with lounge seating on a rooftop.                              |
| `ironpost-hoops--full-court-hour.png`                 | 3:2   | $120.00  | A full indoor basketball court, empty.                                  |
| `ironpost-hoops--half-court-hour.png`                 | 4:5   | $70.00   | A basketball hoop over half a court.                                    |
| `ironpost-hoops--three-on-three-night.png`            | 1:1   | $40.00   | A basketball game or a ball on court under lights, nobody recognisable. |
| `netherby-tennis-club--hard-court-hour.png`           | 4:3   | $90.00   | An empty hard tennis court.                                             |
| `netherby-tennis-club--private-lesson-for-two.png`    | 4:5   | $160.00  | Tennis rackets and balls, or a lesson with nobody recognisable.         |
| `dinkwell-pickleball--court-for-four-hour.png`        | 3:2   | $60.00   | A pickleball court with its net.                                        |
| `dinkwell-pickleball--open-play-pass.png`             | 1:1   | $20.00   | Pickleball paddles and a ball.                                          |
| `dinkwell-pickleball--paddle-date-for-two.png`        | 4:5   | $45.00   | Two paddles and balls on court, or a doubles game from a distance.      |

## What is deliberately not in the catalogue

- **No account photos and no dating profiles.** The seeded accounts own the merchants and nothing
  else: no Date Mode and no profile pictures. Real people on a dating surface must never be shown
  people who do not exist.
- **No reviews or ratings.** A review written by a person who does not exist is a fake consumer
  review. The US FTC rule on fake reviews (16 CFR Part 465, in force since October 2024) prohibits
  it, and it would also mislead real visitors.
- **No payout accounts, no purchases, no money movement.** Every checkout, deposit and gift
  against these merchants is refused, and no permanent ledger rows are written.
