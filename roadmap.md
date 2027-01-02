# Production readiness audit

## Storefront features management
- [x] Inspected the existing owner-only feature switches, category management, homepage category cards, section navigation and seller product rules; no production data changed.
- [x] Owner clarified the scope: hide only the category cards shown on the homepage; existing products remain visible. Revised the proposed database change accordingly.
- [ ] Waiting for owner approval of the revised database change. Afterwards: apply it, build the owner-only Storefront Features Management page, wire homepage/section visibility and seller form choices, and test permissions and restoration.

## Smart Supplier Monitor (SiloShop-owned products only)
- [x] 24 Dec: built as new owner-only records and one owner page (/admin/supplier-monitor): suppliers, product links, option matching, three independent manual/automatic pricing switches, exchange rates (new SYP only), permanent history with undo, background queue and health figures. Everything off (master off, safe mode on, no schedule).
- [x] Trendyol, Moda Selvim and Hepsiburada added as manual-monitoring suppliers (no authorized automatic source); automatic reader exists for suppliers that provide an authorized product data file.
- [x] 14 isolated database tests on five SiloShop test products + 4 reader tests; one self-cancelling live trial on five real SiloShop products (nothing saved); owner page opened read-only as owner; product window checked with sample data.
- [x] 24 Dec: supplier URLs are the main way to link: paste URL (supplier recognised), preview what the page really publishes, several links per product, edit/replace/pause/remove, manual-entry forms, owner-chosen cost source, source label on every value. Reading on for Moda Selvim only; Trendyol (terms) and Hepsiburada (blocks access) manual. 16 new tests (588 total), live preview reads of real Moda Selvim pages, one self-cancelling live trial, owner page checked in a browser without saving.
- [x] 24 Dec (completion): Moda Selvim watched automatically through its public page (availability only, after the lira price is typed once), Trendyol/Hepsiburada manual; central-bank USD/TRY requested every 6 hours while running, owner-typed new-SYP rate, old rates never used, sources/times/conversions shown; returning product without size data keeps monitor-disabled sizes off until confirmed. 5 new workflow tests (593 total); real central-bank and Moda Selvim answers read without saving. Still off/off, no schedule, no link or rate saved.
- [ ] Owner decisions: publish, save the first rates and links, switch on monitoring; optional third-party SYP rate service needs approval.
- [ ] Not tested: saving a real link from the owner page (nothing was saved on purpose), a supplier page that publishes sizes (none of the three does in readable form from here), TRY prices from Moda Selvim (served in EUR to the server).
- [ ] Owner: publish the website (page is not on the live site until then), save exchange rates, link products and enter first checks, then decide when to switch on background monitoring and "apply changes".
- [x] Isolated local staging schedule ran at 13:49, 14:04, 14:19 and 14:34 UTC on 24 Dec. Real pg_cron invoked the copied worker through pg_net; TCMB USD/TRY saved in staging, USD/SYP stayed 145. Fixed staging runs disabled/restored a matched size and updated prices; seller/order/payment/Sham Cash fingerprints and publication fields unchanged. Local schedule paused after completion.
- [x] 24 Dec: owner approved the timing correction only; applied as migration 0097. The production function now accepts checks due within half a scheduling interval, preventing the 30-minute skip. A new isolated regression test reproduces a next-check time five seconds after the tick and confirms it is queued; all 29 Supplier Monitor database tests pass. Verified afterwards: Master OFF, apply changes OFF, no schedule, links, jobs, events or monitor rates.
- [ ] Production activation remains off and needs separate owner approval. Local staging used simplified dependent tables and a local gateway, not a hosted Cloud staging deployment; hosted invocation and full-schema compatibility remain unverified.
- [ ] Not tested: automatic reader against a real supplier data file (no supplier provides one yet), the owner-page central-bank rate button with a real save, Android app (needs a new build to show the page).

## Sham Cash manual payment verification (platform products only)
- [x] Inspected existing payment flow: create_order already assigns Sham Cash only to platform orders; added additive attempts/history tables, owner review, private receipts, order-change handling. Seller/COD/shipping flows untouched; future API functions kept.
- [x] Customer payment page (original QR, holder name, fixed SYP amount, order number, receipt + reference) and owner review screen (approve only with exact received amount, reject with reason, amount mismatch, review, history).
- [x] 27 new tests (20 isolated database rules covering the document's scenarios, 3 page, 4 helper); all 479 tests pass. Feature stays off (flag off, settings inactive); no production orders or payments created.
- [x] Owner exchange-rate control: starting rate 1 USD = 145 new SYP saved, owner-only save/activate with permanent history, pending payments keep their locked rate; 5 more isolated database tests (25 total). Owner rate screen not opened in a browser (no owner session).
- [x] Pre-activation safeguards: order lines/shipping/discount must add up before an amount is issued, SYP-priced orders refused (denomination unknown), tenfold rate change needs confirmation, Sham Cash can only become paid through owner approval. 27 isolated database tests; 486 tests pass.
- [x] Real owner session: rate card shows 145 + history, same-value save accepted, x100 change refused then cancelled, review screen loads; real backend refuses visitors and a signed-in non-owner. Customer page checked in the real app at phone size with a simulated payment answer; QR decodes from the screenshot. No production rows created or changed.
- [x] Activation: switched on 23 Dec by the owner's order; builds that do not send sham_cash_qr_v1 are refused on the server; rate 145, no payments yet, no platform product published (owner publishes, never the agent).
- [ ] Signed Android 1.0.2 (code 17) bundle: blocked — needs the owner's upload keystore on a computer with Android Studio; cannot be built or signed here.
- [ ] Owner confirms the QR beneficiary in the Sham Cash app and completes one real payment test (order, receipt, approval) on the website and the new Android build; nothing counts as verified before that.
- [x] Deep security scan of 23 Dec reviewed: 35 warnings (17 earlier + 18 new), no critical, none on Sham Cash records; reported to the owner. Fixes wait for the owner's choice.
- [x] 24 Dec: seller-controlled wording removed from order-status emails (allowlisted statuses that match the saved order, escaped, seller notes labelled); 19 of 35 warnings fixed (suspended/banned accounts, former staff, coupon details, ratings, tracking flag, deals, ad rows, finished-order cancel, deletion/contact limits, favorites, push endpoints and links); 11 isolated tests.
- [x] 24 Dec: two self-cancelling live trials of the whole Sham Cash flow (order, pound amount, receipt, owner approve/reject, refusals for customer, supervisor, other customer, wrong amounts, old app); nothing saved.
- [ ] 16 warnings left open on purpose (staff-only duplicate alerts and return/reopen decisions, alert trigger by notification id, sign-up code attempts, activity-log connection details, readable hidden categories/options, archived photos, chat last-seen/archived flags): owner decides.
- [x] 24 Dec (second pass): the 6 warnings left open were handled on the owner's request — seller rejection of a return now waits for staff and closed returns are final; chat files are read per use with no links; seller notes are no longer emailed; contact-form limit left as is (no standard request-limit tool on the backend).
- [ ] google-services.json: only the owner can download it from Firebase (Android app com.siloshop.app); the build applies it automatically when present at android/app/.
- [ ] Website publish needed for the notification-link fix in the browser alert worker (server side already live).

## New, Used and Wholesale sections
- [x] Listing section/condition/governorate on shared seller/owner forms, product page, cards, seller/admin filters and new order receipts; all 138 existing products remain New.
- [x] Wholesale unit price, minimum and quantity-tier prices enforced in server pricing (cart/checkout/create_order).
- [x] Separate New/Used/Wholesale browsing with category, recursive subcategory, price and governorate filters.
- [x] Added 4 main categories with 2 extra levels (22 main / 442 sub); owner manages all levels; cycles and deleting in-use categories blocked.
- [x] 452 tests pass (12 isolated database tests); phone/desktop browser check of seller form and section switching, nothing saved.
- [ ] Not verified: real wholesale order end-to-end, owner category screens in browser (test session is a seller, not owner), Android app.

## Uploaded complete platform requirements
- [ ] Governorate coverage and per-governorate free/paid shipping for seller and owner product forms, with server-calculated checkout costs.
- [x] Platform products are Sham Cash only (form, saved data and checkout); seller products unchanged.
- [ ] Sham Cash receiving account number (blocked: user answered «شام كاش» without the account number).
- [ ] Verify multiple product images, unique store names, expanded linked categories, full colors and subcategory fields.
- [x] At least two product images required when publishing a new product; image crop window no longer closes on outside tap.
- [ ] Per-governorate free/paid shipping prices (not started; needs checkout price rule change).
- [ ] Verify saved dimensions and editable custom features on add/edit/detail.
- [ ] Run focused rules tests and browser flows; physical Android testing requires a device and new build; do not publish or mutate customer records.

## Phone social-link recheck and product Telegram sharing
- [x] Open all footer social destinations in a 393×660 browser without replacing third-party responses; Facebook, Instagram, YouTube, TikTok and Telegram loaded. X independently returns HTTP 403 in this environment; working URL unchanged.
- [x] Add Telegram beside existing product sharing, using the shared public URL and app/browser handoff; listing cards unchanged.
- [x] Both visible product Telegram buttons open the saved product URL on phone/desktop without overflow or app errors; actual Telegram share page loaded on phone and desktop (one desktop request returned a blank title). 25 focused tests and automatic build pass.
- [ ] Physical Android app/browser handoff verification (blocked: no device; requires next Android build). Editor-preview restrictions unchanged; no publication.
- [ ] Enable inactive WhatsApp footer icon (blocked: user must supply the official contact/channel URL; question sent).

## Telegram and external social links
- [x] Link the existing Telegram icon to https://t.me/siloshoop; preserve other account URLs and appearance.
- [x] Use normal browser anchors and native HTTPS app/browser handoff for social links and sharing.
- [x] All six social destinations opened by real clicks at 393×660 and 1280×1800; third-party responses intercepted (actual third-party pages not verified). No page errors/overflow; 17 focused tests and automatic build pass.
- [ ] Physical Android app/browser fallback verification (blocked: no device; changes require a new Android build). Editor sandbox blocks remain outside app control; not published.

## Login back navigation
- [x] Reproduced login Back returning to a protected dashboard then redirecting to login; automatic signed-out redirects now replace denied history entries across page/role guards. Explicit login actions and authorization remain unchanged; native no-history auth fallback replaces rather than pushes home.
- [x] Browser Back verified on 393×660 and 1280×1800 across dashboard/orders/favorites/settings/profile/notifications/admin/seller-add-product plus explicit Navbar login; every flow returns to search, no runtime errors. Five role-guard regression tests and automatic build pass.
- [ ] Physical Android hardware Back verification (blocked: no device/emulator); native fallback is source-reviewed, not exercised on a device. No publication or Android release.

## Central admin management and supervisor permissions
- [x] Replaced sparse/error-suppressing customer/store reads with protected paginated account/contact/store/product/order reads; preserve saved financial currencies and explicit error states.
- [x] Advertisement create/edit/delete/activation, placement and duration controls validated; local date editing preserves instants, confirmation on delete, delegated image/destination lookups do not grant showroom access.
- [x] Owner-only supervisor permission editor; server-enforced customer/seller/ad view/manage scopes, immediate revocation, staff-target protections and scoped navigation. Existing review defaults unchanged.
- [x] All 290 tests pass (17 new permission/ad tests); automatic build OK. Real owner navigated buyers (23), sellers (16), stores (15), ads and roles, buyer detail and seller detail with 3 products; ad form opened/cancelled, no runtime errors. No production records mutated.
- [ ] Live supervisor permission changes, customer/store status changes, ad save/image upload/delete end-to-end (blocked: no authorized disposable production records; verified with isolated tests instead). Physical Android and published UI untested; not published.

## Seller store and account deletion
- [x] Diagnosed direct Auth deletion without media/dependency cleanup, restrictive order_items references and admin demotion mislabeled as deletion. Historical failing request logs unavailable; exact screenshot request cause unverified.
- [x] Added separate confirmed store/account server entry points, reauthentication, service-only cleanup, durable media inventory, retry stages and meaningful errors; eligible stores without financial history are physically deleted, not deactivated.
- [x] 40 focused isolated tests plus 4 Deno auth/CORS tests pass; tests use corrected real attribute/attachment fields and cover rollback-only preflight, shared comparisons and retained coupon history. Authenticated own-account confirmation/cancel checked at 393/1280px without submitting deletion; automatic build OK. Both functions deployed; website/Android not published. Full-production-schema isolated fixture and destructive live flow remain unverified.
- [x] Accounts/stores with finished order history can now be deleted: open orders still block; sold products and redeemed coupons are archived without listing content, retained orders lose the deleted person's phone/address/notes, an anonymous «حساب محذوف» placeholder plus soft-deleted login keeps receipts valid without schema changes. 14 isolated deletion tests pass (3 fail without the change); functions deployed; live destructive flow not run.
- [ ] Live destructive end-to-end and physical Android verification (blocked: user explicitly permits isolated tests only; no physical Android device). No publish or Android release.

## Website and mobile loading performance
- [x] Measure public home/search three fresh browser contexts per viewport before/after: search never displayed cards within 15s before; final median 1.79s mobile / 1.91s desktop; API requests 77→16 / 70→18. Homepage timing has no consistent improvement.
- [x] Fix same-page history-key boundary remount loop, guard redundant URL writes, cancel outdated searches, cache filter/brand options only, render 24-card batches in search/category/subcategory, parallelize metadata/deals and recommendation inputs, and prioritize main gallery image. Preserve original uploads and uncached stock reads. Database health low-load, relevant indexes present; no database writes or compute upgrade.
- [x] All 248 tests pass; automatic build OK. Public live search→load more (24→35)→typed search→product→back and saved subcategory checked at 393/1280px with no page errors/overflow; detail navigation 0.91–0.95s. Performance report records limitations and remaining scaling reads.
- [ ] Production and physical Android performance verification (blocked: publication not requested; no physical device/emulator). Authenticated buyer/seller/admin performance not benchmarked in this pass.

## Shipping provinces and staff alerts
- [x] Add seller-owned all/specific province settings, atomic profile/coverage save and shared buyer reads; preserve all-province delivery for all 15 existing applications.
- [x] Enforce every seller's province eligibility inside create_order before writes, recheck fresh settings on checkout submission, show coverage/error feedback and refresh buyer coverage on focus/interval.
- [x] Send per-recipient deduplicated store-request, verified-customer-signup and new-product in-app alerts to active super_admin/moderator users; remove verification-client duplicate source and keep restricted navigation.
- [x] All 246 tests pass, including isolated PostgreSQL guards/recipient/dedup/rollback and actual seller UI choice/save/read-back fixtures; automatic build OK. Read-only live seller settings/public product/notifications render without runtime errors; API grants and applied triggers confirmed.
- [ ] Live seller coverage mutation, real buyer checkout and newly generated staff notification delivery end-to-end (blocked: no authorized disposable production records/events; authenticated checkout account has an empty cart). Not published; physical Android and email/push delivery for new event types not tested.

## Shipping method accuracy
- [x] Confirmed the pictured product already stores variable/0 correctly; specs ignored its mode, and cart/checkout summaries and search inferred free from zero. Centralized mode-aware display, explicit new-product choice, and preserved legacy missing choices without changing saved records or financial logic.
- [x] Verified isolated seller select/save/reload and buyer specs, live saved product specs/shipping at 393/1280px without runtime errors, all 236 tests and automatic build OK.
- [ ] Live seller mutation and authenticated buyer cart/checkout end-to-end (blocked: no authorized disposable seller/buyer data supplied; production products unchanged). No publication or Android changes.

## Super Admin blank-page audit
- [x] Reproduced blank admin pages with real super_admin session: actor_admin_role RPC returned 403 because it is not executable by authenticated clients; AdminLayout then returned null.
- [x] Replaced internal audit-role lookup with existing callable has_role RBAC; added explicit permission error/denial states, route crash recovery and loading cleanup. No database structure, grants or RLS changes.
- [x] Checked all 34 static admin routes using real super_admin session: no render errors or failed data requests after fix; verified saved order detail, category dialog without saving, dashboard aliases, buyer-facing pages and seller entry. 232 tests and automatic TypeScript/build passed.
- [ ] Verify every privileged write and separate seller/buyer account workflows (blocked: no authorized disposable orders/accounts for destructive actions; production records intentionally unchanged).

## Platform owner category management
- [x] Reuse category management with Arabic name, icon, semantic color, optional image, atomic ordering and activation
- [x] Enforce super_admin-only category and category-image writes while preserving public reads and existing products
- [x] Verify 227 tests including isolated permission/save-read-back cases; automatic TypeScript/build OK. Real signed-in non-owner is denied; 17 saved categories render in the drawer and public browsing works without page errors.
- [ ] Verify real super_admin create/edit/reorder/deactivate and image upload end-to-end (blocked: available authorized session is not super_admin; existing production categories untouched).

## Existing moderator permissions and secure buyer–seller chat
- [x] Inspect and reuse current roles, approval functions, policies and chat entry points
- [x] Enable moderator seller approvals and constrain product moderation without granting role management or super-admin tools
- [x] Secure current/legacy conversation creation, multi-seller order contact actions and message writes against unauthorized participants
- [x] Run 218 automated tests including 23 isolated PostgreSQL permission/chat tests; automatic typecheck/build OK. Signed-in non-staff browser access denied on both review pages; existing messaging inbox renders without page errors.
- [ ] Verify live moderator approvals and two-account message send/read-back (blocked: no authorized disposable moderator/buyer/seller test accounts; existing production applications and messages untouched).

## Seller My Store settings
- [x] Inspect existing store fields, navigation, auth, RLS and storage: reused approved seller_applications; all 12 approved sellers have the protected vendor role, no duplicate approved profiles
- [x] Expose My Store at the top of seller navigation; add validation, safe loading/saving, upload busy guards and public business phone/address; guard server ownership, status and field limits without modifying saved business data
- [x] Verify isolated UI save/read-back and public storefront at 393/1280px with zero page errors/overflow; 195 tests pass, automatic build OK
- [ ] Verify live seller save, actual logo/cover storage upload and cross-seller/admin denial end-to-end (blocked: no authorized disposable seller test account; production profiles untouched)

## Independent product tracking
- [x] Merge saved product events immediately in buyer pages, recover subscription/reconnection gaps and guard overlapping detail reads; 184 tests pass. Real authenticated API rejects non-owner with NOT_ALLOWED. Saved detail/tracking pages checked at 393/1280px without overflow; actual seller-to-buyer mutation remains blocked below.
- [x] Restore secure seller-owned product updates, stage timestamps and deduplicated in-app notifications while retaining admin visibility.
- [x] Connect buyer/seller/admin tracking views to saved product state and live updates.
- [x] Run 180 automated tests; verify saved buyer tracking page at 393/1280px, live subscription, Arabic payment text, hidden default and nonexistent-item RPC rejection. Automatic typecheck/build passed.
- [ ] Verify actual seller/admin product updates, visible buyer timelines, simultaneous requests and notification deduplication end-to-end (blocked: all 182 saved orders have tracking disabled; no authorized disposable multi-account test orders, and production rows not changed for testing).
- [ ] Verify physical Android tracking (blocked: no device/emulator available; no Android release built).

## Currency display only
- [x] Correct currency presentation in products, orders, reports, seller/admin lists, comparison and exports; preserve storage, imports and payment logic
- [x] Verify real public USD $20 / SYP 25,000 product pages and mixed comparison signed out, 130 automated tests, no browser runtime errors, and automatic build OK
- [ ] Authenticated cart/checkout, seller/admin reports and invoice export end-to-end (blocked: no permitted test account used; owner's real account untouched)
- [ ] Public guest tracking and wallet currency completeness (blocked: existing payloads omit saved currency; displayed explicitly as unavailable, no database/payment changes)
- [ ] Separate TypeScript and explicit production-build verification (not run manually; platform automatic build OK only)

## Capacitor performance before installation
- [x] Measure public mobile loading three times before/after without the owner's account; total initial requests fell on home/search/categories, but measured load times did not improve consistently
- [x] Defer hidden menus/search lookups, share navigation queries, and coalesce in-flight product metadata without caching stock; preserve native inset setup before splash hide
- [x] Verify search → product without document reload (875ms measured), category drawer, desktop menu, sticky header, 124 unit tests, 40 responsive checks, and automatic build
- [ ] Physical Capacitor performance (blocked: no phone or emulator available)

## Compact mobile screen frame
- [x] Compact the mobile header without removing controls and preserve the fixed bottom bar
- [x] Verify stationary bars and drawer access at 360/375/390/412px, footer clearance in portrait/landscape, 40 responsive checks, 122 automated tests, and automatic build; native safe-area behavior still needs a physical device
- [ ] Physical Android frame verification (blocked: no physical device available)

## Product listing card layout
- [x] Apply large clean images, readable seller/rating/prices and saved-data badges consistently through shared listing cards; badges use saved featured/trending flags and real discounts, without invented rankings or sponsorship
- [x] Verify real homepage/search cards, loaded images, seller names, product navigation, no cart buttons, 360/375/390/412px without document overflow or JavaScript errors; 107 automated tests and automatic build passed

## Final checkout stock validation
- [x] Existing create_order rechecks saved stock with transaction row locks before order creation, checks summed repeated lines and selected variants; no functional changes needed
- [x] Authenticated real RPC rejected overstock, repeated overstock lines, zero-stock variant, missing variant, and zero-stock simple product; orders, stock and cart unchanged; all 104 automated tests passed

## Cart quantity stock limit
- [x] Validate cart quantities and saved-item transfers against fresh product/selected-variant stock and prevent overlapping cart quantity changes
- [x] Verify authenticated one-piece variant cart at 360/375/390/412px, rejected direct update to quantity 2 with saved quantity still 1, actual sold-out purchase block, 104 automated tests, and automatic build; temporary test cart row removed
- [ ] Physical Android verification (blocked: no device or emulator available)

## Order detail product images
- [x] Resolve stored image paths and recover broken snapshots in buyer/seller/admin details without changing orders or layout
- [x] Verify all three accessible saved seller order images, fallback unit tests, 360/375/390/412px, 91 automated tests, and automatic build; physical Android and other account roles were not tested

## Product listing stock consistency
- [x] Remove direct cart actions from product listing cards; preserve product detail purchase controls
- [x] Unify saved-stock indicators across listings and product options; real homepage/detail navigation and search at 360/375/390/412px passed, 86 tests and automatic build passed

## Footer and page navigation
- [x] Move store-opening button to the end of Customer Service
- [x] Reset page scroll on opening, forward/back navigation, and reload; desktop/mobile browser checks, 82 tests and automatic build passed

## Stock availability
- [x] Apply locked sold-out options and consistent seller/buyer product status
- [x] Enforce saved-stock purchase guards and automatic cart/favorites removal
- [x] Verify real seller restock/sell-out, saved cart/checkout options, database rejection guards, 360/375/390/412px and landscape, 80 automated tests and automatic build
- [ ] Verify physical Android stock behavior (blocked: no device or emulator available)

- [x] Fix global responsive, RTL, safe-area, and viewport behavior
- [x] Fix logo and production asset fallbacks
- [x] Fix shared overlays, navigation, cards, and touch behavior
- [x] Fix page-specific mobile clipping in product, forms, admin, and seller screens
- [x] Validate TypeScript, lint, tests, production build, Capacitor config, assets, and responsive routes
- [x] Review active storage finding; public store branding retained by explicit product decision

## Android compatibility re-verification

- [x] Re-audit every route family at small, large, portrait, and landscape Android sizes
- [x] Fix remaining safe-area, bottom-navigation, RTL, asset, and overflow defects
- [x] Re-run authenticated and public browser checks plus Android source validation
- [x] Record remaining device-only or toolchain limitations

### Native build verification

- [x] JDK 21 + Android SDK 36 installed; `./gradlew assembleDebug` and `./gradlew bundleRelease` both succeed
- [x] Release bundle contains web assets, launcher icons, splash resources, and Capacitor config
- [x] Bundle signing verified with a throwaway test key (real release key stays on the owner's machine)
- [x] 77 checks over the bundled Android assets in an Android WebView user agent at 320×640, 360×800, 373×812, 412×915, 480×960, 800×360, 915×412: no overflow, clipping, broken images, or page errors
- [x] Fixed collapsed header navigation row at widths ≥768px (landscape)

### Remaining owner-only step

- Signed production AAB must be built locally with the private upload keystore (`docs/android-signing.md`).

## Banner and campaign visibility

- [x] Fix responsive banner image/text separation
- [x] Render active native ads in all configured placements
- [x] Add campaign date controls and status visibility in admin
- [x] Verify database reads, live activation, images, and responsive layouts

## Device image uploads

- [x] Inventory every image-capable form and existing upload path
- [x] Add shared URL + device upload controls with preview, replace, and delete
- [x] Integrate across admin, vendor, profile, review, return, and messaging image forms
- [x] Verify Android-compatible file selection, responsive previews, storage cleanup, and existing URL flows
- [x] Confirm subscription and points systems remain untouched

## Admin action reliability

- [x] Fix product flag authorization function signature
- [x] Unify user ban and activation behind audited admin actions
- [x] Fix force-logout authentication for opaque server keys
- [x] Verify database admin boundary; non-admin product action correctly returns not_authorized
- [ ] Verify privileged admin mutations end to end (blocked: available test session is not an admin)

## Activation toggle reliability

- [ ] Trace admin mutations and public visibility filters for every toggle-backed section
- [ ] Fix persistence, immediate refresh, and clear feedback without touching subscriptions or balances
- [ ] Verify database policies and desktop/mobile/Android-visible behavior

## Google Play demo catalog

- [x] Add 20 clearly labeled TEST DATA products across active categories and brands
- [x] Verify database persistence and public visibility without touching subscriptions or balances
- [x] Test product display on desktop, mobile, and Android WebView sizes
## Current Android UI and navigation pass

- [x] Fix shared safe-area spacing, RTL wrapping, and viewport overflow
- [x] Fix product-card mobile alignment and action layout
- [x] Fix login/register and Android hardware Back navigation history
- [x] Verify representative pages at small/large portrait and landscape Android sizes

## Physical Android device verification

- [ ] Build and upload the current Android WebView APK to a real-device cloud
- [ ] Verify RTL, safe areas, margins, and overflow on small and large Android phones
- [ ] Verify system Back across Home, Login, Register, product, cart, and modal flows
- [ ] Record device models, Android versions, screenshots, and any remaining blocker

## Fixed mobile bars and footer clearance

- [x] Unify safe-area and content heights for mobile navigation and product purchase bars
- [x] Reserve the exact fixed-bar height after page footers, including preview-only product notices
- [x] Run automated footer visibility and click-clearance checks across Android portrait and landscape sizes

## Comprehensive mobile overlap repair

- [x] Fix overlapping headings, controls, product rows, form actions, and footer content shown in Android screenshots
- [x] Apply safe shared wrapping and shrinking rules to Arabic text and interactive controls without visual redesign
- [x] Audit representative public, buyer, seller, and admin screens at narrow Android widths
- [x] Run automated tests and verify corrected screens visually

## Android responsive density and comparison repair

- [x] Contain and compact the comparison matrix at 360–412px without page-level cropping
- [x] Compact shared mobile cards, controls, overlays, search, product details, and seller layouts
- [x] Verify portrait and landscape Android viewports, existing tests, and production build status

## Share & export centralization
- [x] Central share (src/lib/share.ts) and export (src/lib/exportFile.ts) utilities; all callers migrated; tests added

## Mobile chat clipping repair
- [x] Bound chat and inbox height; reserve non-shrinking composer and header space
- [x] Verify chat controls at 360, 375, 390, and 412px with an isolated empty-thread fixture; all 63 existing tests and automatic build passed
- [ ] Physical Android chat verification (blocked: no device or emulator available)

## Seller shipment tracking page
- [x] Render independent saved seller shipments with vertical RTL timelines and product details
- [x] Verify completed/current/future states, independent refresh/reload, 360/375/390/412px plus landscape, 71 automated tests, and automatic build using isolated signed-in browser fixtures
- [ ] Verify real saved multi-seller order end to end (blocked: available account has no orders; no customer orders changed for testing)
- [ ] Verify tracking on physical Android/PWA installation (blocked: no device or emulator available)

## Top bar Home item + gradient wordmark
- [x] Add "الرئيسية" with home icon next to the logo in the top bar (both themes)
- [x] Paint the SiloShop wordmark with the logo's purple→pink→orange→yellow gradient via theme-aware tokens
- [x] Verify light/dark at 360/393/1280px, Home click navigates, no overflow or wrap, 130 tests, automatic build OK

## Flexible product image cropping
- [x] Extend existing crop tool with custom dimensions, ratios, fit/fill and quality-preserving output
- [x] Align seller/admin/variant product uploads with selected dimensions; product storage accepts 50MB, other limits unchanged
- [x] Isolated live dialog: original ratio, invalid dimensions, fit 600×900, fill 1200×1600 at 360/393/412px, cancellation and output image rendering; 135 tests and automatic build passed
- [ ] Authenticated storage upload, product form save/edit/read-back and live AI assessment (blocked: owner's account prohibited; no permitted test account supplied)
- [ ] Physical mobile/Capacitor and 8000×8000 device memory verification (blocked: no device available)

## Row-anchored product bulk actions
- [x] Reposition existing bulk toolbars beneath the last selected visible product, preserving selection and actions
- [x] Verify selection and deselection at 375/1280px with isolated product responses, no overlap or overflow; 168 automated tests and automatic build passed (live admin account not used)

## Coupon dates and product thumbnails
- [x] Validate optional local start/end dates before saving, preserve strict server ordering, and reuse existing image resolution/fallbacks
- [x] Browser verification at 375/1280px with Arabic locale and Damascus timezone: reject invalid ordering, submit/read back valid fixture coupon, load saved/secondary/placeholder images, no overflow; 175 tests pass plus date tests in Damascus/New York; live production creation and physical Android not tested

## Footer Google Play badge
- [x] Add the official Google Play badge to the footer next to the social icons, linking to https://play.google.com/store/apps/details?id=com.siloshop.app, clickable as a whole on mobile and desktop, without touching other functionality or the Android app
- [x] Verify live preview at 393px (2x phone density) and 1280px: badge rendered from the official 646x250 asset, right edge flush with the Facebook icon (RTL start alignment), every badge edge resolves to the store link, click opens the Play Store URL, zero horizontal overflow, 189 automated tests and automatic build OK; physical Android not tested

## Footer bottom-bar clearance
- [x] Reserve the fixed bottom bar plus a margin inside the footer on phones so its last item is never flush against the bar; desktop and tablet padding unchanged
- [x] Verify home, categories, product and contact at 393x660 (2x and 2.75x density, signed out and signed in, with a 24px bottom safe area): copyright and "حذف الحساب" fully above the bar, ~79px clearance, no overlap or horizontal overflow; 189 automated tests and automatic build OK; physical Android not tested

## Homepage ad carousel management (owner only)
- [x] "إدارة الإعلانات" page: add/edit/delete, draft/publish, image upload/replace, title/description/price/destination, order, dates, autoplay and slide duration, live preview, per-ad impressions/clicks. Owner-only database rules; 13 isolated tests; owner CRUD/schedule/reorder/settings checked in the preview with test ads removed afterwards.
- [ ] Live impression/click recording on a published ad and physical Android check (not run: would show a test ad to real visitors; no device).

## Final security audit (Nov 8)
- [x] Deletion retention, buyer financial isolation, owner finance pages, role regressions checked on desktop/phone; 315 tests pass.
- [x] Limit platform-wide revenue/report/payout data to Super Admin on the server: approved SQL applied verbatim (15 functions, 7 rules), finance pages owner-only; 3 supervisors, buyer and seller refused/own-only, owner full access verified with real sessions; 3 isolated tests; 319 tests pass. Rollback script kept in Files.
- [x] Archived the 19 "[TEST DATA]" products in the owner's store (approved); order/payment/history fingerprints unchanged; best-sellers now show real products.
- [ ] Physical Android verification (blocked: no device; Android needs a new build for screen changes).

## Ad Management final checks (Nov 8)
- [x] Unused test ad pictures removed after reference scan; owner can now remove ad pictures (storage read rule).
- [x] Phone-size owner flow, controlled view/click tracking, owner-only permissions, best-seller fallback verified.
- [ ] Physical Android check (blocked: no device; screen changes need a new Android build).

## Add-product form improvements
- [x] Subcategory picker in the platform add/edit product window (seller pages already have it)
- [x] Add-product window closes only via Close/Cancel; unsaved entries kept when reopened
- [x] Length/width (cm) fields saved on platform + seller add/edit, shown on product page
- [x] Seller-defined product features (title/value list) saved and shown in a «ميزات المنتج» section; verified with one hidden test product (then deleted), 348 tests pass
- [ ] Physical Android check (blocked: no device; needs next app update). Seller-account save not run live (owner session only).

## Both domains and App Links
- [x] Add siloshop.net back to Android verified product links (versionCode 15); website address shown at the bottom of every page.
- [x] Superseded: owner chose www.siloshop.net only; stray DNS record confirmed removed.

## App layout overlap
- [x] Audited 27 buyer/seller pages at 360px in app mode: no overlap at normal text size except footer logo (fixed). Large phone text size reproduces clipping.
- [x] Audited all 36 admin pages at 360px in app mode as the owner: fixed squeezed rows (buyers, sellers, stores, users, categories, banners, payments, stock alerts, announcements, activity log, home lists), split multi-currency totals onto separate lines, fixed wrapped report tabs, chart number labels, subcategory/seller-request headers, orders table side-scroll, broken store logos.
- [x] Follow the phone's text size instead of blocking it: the app enlarges text together with fields, buttons and pictures (up to 130%); crowded rows stack only when text is enlarged. Re-checked buyer, seller and admin pages at 130%; normal size pixel-identical.
- [ ] Verify on a real Android phone with large system text (blocked: no device; Android build not compiled here).

## Shared links open in the app
- [x] App opens shared product, store, category, comparison and shared-favorites links (versionCode 16). Stray DNS record confirmed gone; www.siloshop.net verification accepted by Google.
- [x] Owner chose www.siloshop.net only (primary kept): app links now claim www only, so the siloshop.net redirect no longer blocks verification.
- [ ] Reinstall/update the app on the phone so Android re-checks links (blocked: needs new build uploaded by owner).

## Domain, DNS and Google audit (Nov 8)
- [x] DNS clean (only Lovable A + verification TXT), SSL valid on both, Google confirms www links the app, Googlebot gets 200, robots/sitemap OK.
- [x] Each page now gives Google its own www address (previously every page pointed at the homepage); missing pages marked noindex.
- [ ] Compare the SHA-256 with Play Console → App integrity → App signing (blocked: needs owner's Play Console access).
- [ ] Build and upload versionCode 16 (blocked: owner's build/upload).
- [ ] Connect Google Search Console to read real indexing data (blocked: owner's Google account).

## Performance audit (Nov 8)
- [x] Measure real-visitor speed, backend health, slow queries, bundle size, images
- [x] Fix root causes found (no design/business-logic changes)
- [x] Re-measure before/after and report (lab only; real Android/Syrian networks not testable here)

## Color images, linked colors and platform product form parity
- [x] Per-color images in the shared colors/sizes editor (seller + platform); picking a color shows its picture first in the gallery
- [x] Link products as color alternatives (Trendyol-style thumbnails with orange frame, navigate to each color's page); same owner/type enforced in the database
- [x] Orders keep the exact color/size label and color picture (checked with a rolled-back buyer order, picture unchanged after seller edit); admin order details and seller email now show it
- [x] Platform product add/edit reuses the seller Add/Edit pages with owner-only platform shipping/payment settings; old platform window removed
- [x] 405 tests, typecheck and build pass; owner saved and reopened a draft platform product with two colors, a color picture and a size (test product removed afterwards)
- [ ] Real buyer checkout on a platform product (blocked: platform products are switched off for buyers until the platform marketplace is turned on); Android app needs a new build

## Digital category, unique store names, X, mobile push
- [x] Add «المنتجات الرقمية» category with its own icon.
- [x] Block new or renamed stores whose name is already used by another seller (server-enforced, instant form feedback); keep the two existing duplicates. Rolled-back database test passed.
- [x] Rename Twitter to X (icon, label, share links) everywhere. Footer links to x.com until the user supplies a SiloShop X account.
- [x] Phone/web push built: device list, automatic sending on alerts, Android permission/channel, bell + settings toggle, sign-out unregister.
- [ ] Push delivery live (blocked: user declined the Firebase connection card for now; needs Firebase with web push, plus google-services.json in the Android project and a rebuild).
- [x] Security: returns list no longer leaks all returns for unknown list types.
- [x] Security: chat list now follows normal access rules (rolled-back check: 7 of 7 chats and names still shown).
- [x] Security: login no longer reveals whether an email is registered (user chose the general message).

## Native push (Trendyol-style)
- [x] Chat, offers/coupons (opt-out via «العروض الترويجية» + own switch), seller sale alerts open seller orders, one device alert per chat/order, no double alert while app/site is open, owner can send «عرض أو كوبون».
- [ ] Live delivery tests (foreground/background/closed, Android device) — blocked: Firebase connection + android/app/google-services.json + app rebuild.

## Sham Cash go-live (owner authorized Dec 24, only after all critical checks pass)
- [x] Pre-activation checks from here: 486 tests, quick security scan clean, live settings and access rules read (nothing changed).
- [ ] Deep security scan result (started Dec 24).
- [ ] New Android build containing the Sham Cash payment page, installed/published (blocked: owner's build; versionCode 16 predates the page).
- [ ] QR scanned with the real Sham Cash app, beneficiary confirmed (blocked: owner's phone).
- [ ] Owner publishes the SiloShop-owned products to sell (all 200 are hidden today).
- [ ] Switch Sham Cash on and run one real order end to end (blocked: the three items above and owner's go-ahead).
- [x] Sham Cash switched on (2026-12-24): old app versions refused on the server, versionCode 17 / 1.0.2 prepared. Waiting on owner: publish Android build, publish platform products, real QR scan and transfer test.

## Security warnings selected Dec 24 (18 issues)
- [x] 14 fixed (repeat staff actions, closed returns, hidden catalog rows, chat seats, connection details, ad visit time, best-seller count, suspended profile edits, push sender token); 2 marked not applicable (announcement end date, sign-up code attempt cap).
- [x] Hidden review photos move to private storage (trigger + review-photo-visibility); not run with a real hidden review (none exist).
- [x] Product photos of unpublished/archived products marked not applicable (public by design, not listable, order history depends on them).
- [ ] Owner to decide (found while checking, not changed): a review's author can un-hide their own hidden review; photos of deleted reviews, replaced review photos and deleted products stay in storage.
- [ ] Publish the website so chat "last seen" uses the new reading (old pages show no last seen until then).
- [x] Banner files staff-only, seller ratings follow store visibility, announcement dates staff-only (Dec 24). The three warnings were already marked ignored, so the Security tab still lists them that way.
- [x] Sign-up code screen asks for the account password; strangers spend a separate tally (screen checked with a simulated reply; no real sign-up run).
- [ ] Remove the no-password path for the sign-up code once the old Android version is retired (blocked: owner publishes 1.0.2).
- [ ] Publish the website: the live «الإعلانات النصية» admin page cannot load its list until then.

## Final pre-launch pass (Dec 24, later)
- [x] New deep scan on the latest code: 18 warnings; 12 fixed in migration 0090 (sales counts, coupons of closed stores, suspended accounts in reviews/chat, hidden products' deals/reviews/replies, delivery ratings, repeat product rejection, stock on reopened orders).
- [ ] Left open for the owner's decision (by design or low impact): seller rejects a return first and staff can overturn it (3 entries), seller notes in order emails, chat file links valid up to 1 hour, contact form limit per email.
- [ ] Owner: verify the Play upload key fingerprint (docs/android-signing.md), add android/app/google-services.json, build and publish signed 1.0.2 (17), publish the website, publish platform products, first real in-app Sham Cash order.

## Security issues selected Dec 24 (12 issues, third pass)
- [x] Fixed in migration 0093 + send-push-notification: owner-only subcategory edits, store requests start pending, suspended stores lose violation/stock reads, suspended accounts lose chat reads, reviews/replies follow product visibility, reopened orders count coupons and sale units again, returns cannot repeat a line or exceed the bought quantity, direct pushes owner-only.
- [x] Marked not applicable: suspended seller reading own store request, staff notes in order emails, store logo links valid up to 1 hour, review photos of hidden listings.
- [ ] Owner to decide (same pattern, read but not changed): suspended stores still read their own orders, order items, payments, payouts, coupons, returns, followers and product review log; supervisors can still edit brands and partners; suspended accounts still read their notifications, chat seat row and return messages.

## Storefront Features Management (24 Dec)
- [x] Owner approved; migration 0098 applied as reviewed: New / Used / Wholesale / Shop by Category switches and a per-category homepage switch, all OFF; sellers blocked in the database from adding or moving products into switched-off sections or categories. No record deleted.
- [x] Owner page «إدارة ميزات المتجر» (owner-only route and menu), storefront entry points and homepage category cards follow the switches live, seller add/edit forms offer only enabled choices.
- [x] Checked: homepage and search on desktop and phone show no section bar or category block and still list products; simulated switch-on shows only the enabled ones; isolated database test of the seller rule; non-owner account refused on the owner page.
- [ ] Owner page not opened with the real owner account (the session available for checks is not the owner); switches were never clicked against the live store.
- [ ] Publish the website (and a new Android build) so visitors get the hidden sections; until then the live site still shows them.
- [x] 25 Dec revision: New Products and Shop by Category ON, all 22 category cards ON, Used and Wholesale OFF and hidden from listings, search, direct links and seller filters; no database structure change.
- [x] 25 Dec: owner removed the «قسم المنتج» picker and the "adding products is stopped" notice from the seller add/edit product forms; the section now comes from the owner's switches and the owner's platform product form keeps its picker.
- [x] 25 Dec: owner removed «حالة المنتج» and «موقع المنتج» from both the seller form and the owner's platform product form; saved products keep their stored condition and governorate.
- [x] 25 Dec: owner removed «اسم المنتج بالإنجليزية» from the seller and platform add/edit product forms; saved products keep their stored English name.
- [x] 25 Dec: owner removed «وصف مختصر» from the seller and platform add/edit product forms; saved products keep their stored short description.
- [x] 25 Dec: owner moved «الطول (سم)» and «العرض (سم)» out of the basic info block into the «الألوان والمقاس أو العمر» section on both the add and edit product forms; saved values and validation are unchanged.
- [x] 25 Dec: owner removed the «SEO (اختياري)» section (الرابط المختصر, عنوان SEO, وصف SEO, كلمات مفتاحية) from both the add and edit product forms; saved products keep their stored SEO values and new products get the auto-derived link.
- [x] 25 Dec: owner removed the «الخيارات والمتغيرات» note from the add product form; the edit product form keeps it as the place where sellers add colors and sizes.
- [x] 25 Dec: seller add/edit product forms offer the Syrian pound only; platform product forms keep both currencies; the 221 saved USD products keep their currency and prices (owner's decision, no conversion).

## Existing category hierarchy expansion (24 Dec)
- [x] Audited the 22 existing categories and 446 subcategories; provided the pre-implementation report with exact parent paths for 887 additions.
- [x] Imported 887 additions in one transaction (total 1,333); identical saved-row hashes for all 22 categories, 446 original subcategories, products, orders, feature flags, RLS policies and Supplier Monitor settings. No duplicate siblings or invalid parents.
- [x] Category reads are paginated in the shared seller/platform forms, public navigation, owner subcategory editor, browsing and search. Preview: both seller forms and category browsing load all 1,333 rows; deep search filter saves the correct ID; mobile deep browsing works. No real product saved.
- [x] Targeted category/hierarchy/database-guard checks and full regression suite passed; latest TypeScript check is build OK. Shipping test mock now models paginated reads.
- Verification limits: owner-only platform screen and installed Android/PWA were not exercised. Shared platform add/edit category readers use the tested paths. No publishing or APK generation was performed.
- Live-data caveat: original products matched immediately after import, but a later whole-product-table fingerprint differed while count stayed 266; no product edit operation was performed and no live product was overwritten.

## Seller add/edit field consistency (29 Dec)
- [x] Audited both seller forms and all product-form routes: English name, short description, condition/location, seller section and SEO are absent; dimensions are in the sizes panel; variants remain in edit only as requested.
- [x] Seller edit dropdown offers SYP only even for saved USD products; saved prices/currency remain unchanged until explicitly changed. Platform forms retain both currencies.
- [x] Verified add/edit as a seller on desktop and phone; 13 currency/shared-field tests passed. No product saved and no publishing performed; installed Android/PWA and owner platform screen were not exercised.

## Private photos for products that are not public (2 Jan 2027)
- [x] Stage 1: private photo storage, access rule (seller, staff, people with an order for the product), website/app support for opening those photos, clean fallback on the two tracking pages, store deletion covers the private storage. No photo moved; the security finding stays open.
- [x] Stage 2 built and switched OFF: products, color pictures, marketplace switch, ads and showroom queue product-photo-visibility, which moves files to the store product_photo_moves() says. Dry run: 1,705 photos of products that are not public + 440 left behind by deleted products/replaced photos would become private. Nothing moved.
- [ ] Stage 3 (waits for the owner to publish the website and release the Android update, or to accept broken pictures in old Android builds): check the live bundle contains product-images-hidden, add the 'product_photo_visibility' token to internal_service_tokens, trigger one run, verify counts and an old link, then close the finding.
