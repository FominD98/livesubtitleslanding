// Store-link instrumentation. Routes the primary CTA to the visitor's own
// store, stamps every store link with a campaign id so the store consoles can
// attribute the install back to the page it came from, and fires Yandex Metrika
// goals for the click itself.
//
// Campaign id (`cidToSet`): incoming ?utm_campaign / ?cid if present, otherwise
// derived from the pathname -> `site_organic_<page_slug>`.
// Source/medium (`playSource` / `playMedium`): incoming ?utm_source /
// ?utm_medium if present, otherwise the organic `live-subtitles.com` /
// `referral` pair. Only Play carries them; MS and Apple take a campaign only.
//
// Per store:
//   Microsoft Store  ?cid=<id>        -> Partner Center > Acquisitions > Custom campaign
//   MS web installer ?cid=<id>        -> same report: get.microsoft.com/installer/download
//                                        hands the cid on to the Store install
//   App Store        ?ct=<id>         -> App Store Connect > App Analytics > Campaigns
//                                        (shortened to Apple's 40-char cap, see toAppleCt)
//   Google Play      ?referrer=utm_source=...&utm_medium=...&utm_campaign=<id>
//                                     -> Play Console > Acquisition reports > User acquisition,
//                                        and the app can read it via the Install Referrer API
//   Chrome Web Store ?utm_source=...&utm_medium=...&utm_campaign=<id>
//                                     -> CWS Developer Dashboard > Analytics > Acquisition.
//                                        The extension is a separate product: no Google Ads
//                                        conversion, so it doesn't train the app's bidding.
//
// Metrika goals fired here (create them in the counter or they record nothing):
//   store_click_any, store_click_windows, store_click_mac, store_click_ios,
//   store_click_android, store_click_chrome, tv_interest, installer_download
//
// Installer A/B (desktop Windows only): 'wi' = the homepage CTA downloads the
// Store web installer, 'st' = it opens the Store page as before. The variant is
// drawn once per session, rides on the MS cid as a _wi / _st suffix and goes
// into Metrika and GA4 as ab_variant. Mac, iOS, Android and Linux visitors are
// not in the test and keep their ids unsuffixed.
//   'split' — 50/50;  'wi' — everyone gets the installer;  'st' — everyone gets
//   the Store page (the old behaviour). The suffix is added in all three modes.
(function () {
    var LS_INSTALLER_AB = 'wi';
    var YM_COUNTER = 101009280;
    var APPLE_PT = '128624979';
    var params = new URLSearchParams(location.search);

    // Affiliate link: ?via=<code> on any page. The code lives in a first-party
    // cookie for 60 days (last affiliate click wins) and becomes this visitor's
    // store campaign `aff_<code>` unless a utm campaign came in this session.
    // That way the install shows up under the affiliate in Partner Center and
    // Play, and the Windows app later hands the campaign to /buy/ as
    // utm_campaign. /buy/ and /ext/buy/ also read the cookie straight into
    // Paddle custom_data.via. Codes are [a-z0-9-] only: without underscores
    // `aff_<code>_wi` splits back into code and installer arm unambiguously.
    var AFF_CODE = /^[a-z0-9][a-z0-9-]{1,31}$/;
    var affCode = '';
    try {
        var incomingVia = (params.get('via') || '').trim().toLowerCase();
        if (AFF_CODE.test(incomingVia)) {
            affCode = incomingVia;
            document.cookie = 'ls_via=' + incomingVia + '; Max-Age=5184000; Path=/; SameSite=Lax; Secure';
            if (typeof window.gtag === 'function') window.gtag('event', 'affiliate_visit', { via: incomingVia });
            if (typeof window.ym === 'function') window.ym(YM_COUNTER, 'params', { affiliate: incomingVia });
        } else {
            var viaCookie = document.cookie.match(/(?:^|;\s*)ls_via=([a-z0-9-]+)/);
            if (viaCookie && AFF_CODE.test(viaCookie[1])) affCode = viaCookie[1];
        }
    } catch (e) { /* cookies unavailable */ }

    var incoming = params.get('utm_campaign') || params.get('cid');
    var incomingSource = params.get('utm_source');
    var incomingMedium = params.get('utm_medium');
    // Any utm-bearing entry is a fresh touch, so the whole triple is rewritten
    // at once: pairing a new campaign with the previous visit's source would
    // file the install under a channel it did not come from.
    if (incoming || incomingSource || incomingMedium) {
        try {
            setOrClear('lsCid', incoming);
            setOrClear('lsUtmSource', incomingSource);
            setOrClear('lsUtmMedium', incomingMedium);
        } catch (e) { /* private mode */ }
    }
    function setOrClear(key, value) {
        if (value) sessionStorage.setItem(key, value);
        else sessionStorage.removeItem(key);
    }

    var campaign = '';
    var utmSource = '';
    var utmMedium = '';
    try {
        campaign = sessionStorage.getItem('lsCid') || '';
        utmSource = sessionStorage.getItem('lsUtmSource') || '';
        utmMedium = sessionStorage.getItem('lsUtmMedium') || '';
    } catch (e) {
        campaign = incoming || '';
        utmSource = incomingSource || '';
        utmMedium = incomingMedium || '';
    }

    function pathToCid() {
        var p = location.pathname || '/';
        p = p.replace(/\/index\.html?$/i, '/').replace(/\.html?$/i, '');
        p = p.replace(/^\/+|\/+$/g, '');
        if (!p) return 'site_organic';
        var slug = p.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
        if (!slug) return 'site_organic';
        var cid = 'site_organic_' + slug;
        return cid.length > 64 ? cid.slice(0, 64).replace(/_+$/, '') : cid;
    }

    // The incoming campaign reaches three store consoles verbatim, so the same
    // charset rule as the organic ids applies to it: a space, cyrillic or an
    // unexpanded ad-platform macro would otherwise show up percent-encoded in
    // the reports, and a bare `&` inside it would forge extra utm keys in the
    // Play referrer. Case is preserved — live campaigns are already named.
    var CID_MAX = 64;
    function toCampaignId(raw) {
        if (!raw) return '';
        var v = String(raw).trim()
            .replace(/[^A-Za-z0-9._-]+/g, '_')
            .replace(/^[._-]+|[._-]+$/g, '');
        if (!v) return '';
        return v.length > CID_MAX ? v.slice(0, CID_MAX).replace(/[._-]+$/, '') : v;
    }

    var fromAffiliate = !toCampaignId(campaign) && !!affCode;
    var cidToSet = toCampaignId(campaign) || (fromAffiliate ? 'aff_' + affCode : '') || pathToCid();

    // Apple's App Analytics campaign token is capped at 40 chars; our ids run up
    // to 49. Trading the `site_organic_` prefix for `org_` fits every current
    // page (max 40, no collisions across 908 pages). A future page with a very
    // long slug would get truncated on an underscore boundary.
    var APPLE_CT_MAX = 40;
    function toAppleCt(id) {
        if (id === 'site_organic') return 'org';
        var t = id.indexOf('site_organic_') === 0 ? 'org_' + id.slice(13) : id;
        return t.length > APPLE_CT_MAX ? t.slice(0, APPLE_CT_MAX).replace(/_+$/, '') : t;
    }
    var appleCt = toAppleCt(cidToSet);

    // Only a Windows desktop can run the installer. detectOS() below files
    // Linux under 'win' (it only has to pick a store), so this checks the UA
    // directly; Xbox and Windows Phone also carry "Windows NT".
    function isWindowsDesktop() {
        var ua = navigator.userAgent || '';
        return /Windows NT/.test(ua) && !/Xbox|Windows Phone|Mobile/.test(ua);
    }
    function pickVariant() {
        if (!isWindowsDesktop()) return '';
        if (LS_INSTALLER_AB === 'wi' || LS_INSTALLER_AB === 'st') return LS_INSTALLER_AB;
        var v = '';
        try { v = sessionStorage.getItem('lsAbInst') || ''; } catch (e) { /* private mode */ }
        if (v !== 'wi' && v !== 'st') {
            v = Math.random() < 0.5 ? 'wi' : 'st';
            try { sessionStorage.setItem('lsAbInst', v); } catch (e) { /* private mode */ }
        }
        return v;
    }
    var abVariant = pickVariant();

    // The suffix is what tells the two arms apart in Partner Center, so on
    // overflow the base gives way, never the suffix.
    function withVariant(id, v) {
        if (!v) return id;
        var suffix = '_' + v;
        if (id.length + suffix.length > CID_MAX) {
            id = id.slice(0, CID_MAX - suffix.length).replace(/[._-]+$/, '');
        }
        return id + suffix;
    }
    // Microsoft links only: Play and Apple keep the plain id.
    var msCid = withVariant(cidToSet, abVariant);

    // Play Console shows source/medium verbatim, so an unsanitised value from
    // the ad link (spaces, cyrillic, an unexpanded {source_type} macro) would
    // land in the report as percent-encoded noise and split one channel across
    // several rows. Anything outside the utm charset collapses to `_`.
    var UTM_VALUE_MAX = 64;
    function toUtmValue(raw, fallback) {
        if (!raw) return fallback;
        var v = String(raw).trim().toLowerCase()
            .replace(/[^a-z0-9._-]+/g, '_')
            .replace(/^[._-]+|[._-]+$/g, '');
        if (!v) return fallback;
        return v.length > UTM_VALUE_MAX ? v.slice(0, UTM_VALUE_MAX).replace(/[._-]+$/, '') : v;
    }
    var playSource = toUtmValue(utmSource, 'live-subtitles.com');
    var playMedium = toUtmValue(utmMedium, fromAffiliate ? 'affiliate' : 'referral');

    function reachGoal(name, params) {
        if (typeof window.ym === 'function') {
            try {
                if (params) window.ym(YM_COUNTER, 'reachGoal', name, params);
                else window.ym(YM_COUNTER, 'reachGoal', name);
            } catch (e) { /* counter not ready */ }
        }
    }
    var abParams = abVariant ? { ab_variant: abVariant } : null;

    // GA4 получает одно событие store_click с параметрами вместо пяти отдельных
    // целей: в отчётах GA4 разрез по параметру удобнее, чем зоопарк имён.
    function ga4StoreClick(store, url) {
        if (typeof window.gtag !== 'function') return;
        var p = {
            store: store,
            campaign_id: store === 'microsoft' ? msCid : cidToSet,
            page_path: location.pathname,
            link_url: url || ''
        };
        if (abVariant) p.ab_variant = abVariant;
        // install_campaign is already a registered event dimension (the app
        // reports the cid under it), and the property is at its 50-dimension
        // cap — so the label rides there too; its _wi / _st suffix is the arm.
        p.install_campaign = p.campaign_id;
        // The extension is a separate product: its own event, so app funnels that count
        // store_click as a download (dash Campaigns, Site) don't pick it up.
        var name = store === 'chrome_web_store' ? 'extension_click' : 'store_click';
        try { window.gtag('event', name, p); } catch (e) { /* gtag not ready */ }
    }
    function ga4InstallerDownload(url) {
        if (typeof window.gtag !== 'function') return;
        var p = { cid: msCid, install_campaign: msCid, page_path: location.pathname, link_url: url || '' };
        if (abVariant) p.ab_variant = abVariant;
        try { window.gtag('event', 'installer_download', p); } catch (e) { /* gtag not ready */ }
    }

    var STORES = {
        win: 'https://apps.microsoft.com/detail/9ph1r9djg47s',
        mac: 'https://apps.apple.com/app/live-captions-translator/id6760197210?platform=mac',
        ios: 'https://apps.apple.com/app/live-captions-translator/id6760197210',
        android: 'https://play.google.com/store/apps/details?id=com.livesubtitles.android'
    };
    var STORE_LABEL = {
        win: 'Microsoft Store', mac: 'Mac App Store', ios: 'App Store', android: 'Google Play'
    };

    function detectOS() {
        var ua = navigator.userAgent || '';
        var p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
        if (/iPhone|iPad|iPod/.test(ua) || (/Mac/.test(p) && navigator.maxTouchPoints > 1)) return 'ios';
        if (/Android/.test(ua)) return 'android';
        if (/Mac/.test(p) || /Macintosh/.test(ua)) return 'mac';
        return 'win';
    }

    // The platform/language pages hardcode their primary CTA to the Microsoft
    // Store, so a Mac/iPhone/Android visitor is sent to a store they cannot
    // install from. Point it at their own store instead. Windows is left alone,
    // which keeps the pre-JS href correct for the majority and for crawlers.
    // index.html and the articles route their own CTAs inline; this only touches
    // `a.cta` and `a.btn` (pricing.html: "Choose Pro", "Buy 300 minutes"…),
    // never the store names mentioned in body copy.
    // Linux and ChromeOS have no app: a Chromium browser there gets the Chrome
    // extension, others keep the link (detectOS() files them under 'win').
    var EXTENSION_URL = 'https://chromewebstore.google.com/detail/jhelhgbpeofamhdcgmclkmnfjbimjdja';
    function noAppDesktop() {
        var ua = navigator.userAgent || '';
        if (/Android/.test(ua) || !/CrOS|Linux/.test(ua)) return '';
        return /Chrome\//.test(ua) ? 'extension' : 'none';
    }
    function routeStoreCta() {
        var os = detectOS();
        var noApp = noAppDesktop();
        var href = noApp === 'extension' ? EXTENSION_URL : (os === 'win' ? '' : STORES[os]);
        if (!href) return;
        // Only Live Subtitles (9ph1r9djg47s): the /captions/ pages sell Live Captions, a Windows-only app
        // with its own Store id — its buttons must not be re-pointed at Live Subtitles stores.
        var ctas = document.querySelectorAll('a.cta[href*="9ph1r9djg47s" i], a.btn[href*="9ph1r9djg47s" i]');
        for (var i = 0; i < ctas.length; i++) {
            var a = ctas[i];
            a.href = href;
            a.setAttribute('rel', 'noopener');
            // "Try it free — Microsoft Store" would now be a lie.
            if (a.textContent && a.textContent.indexOf('Microsoft Store') !== -1) {
                a.textContent = a.textContent.replace('Microsoft Store', noApp ? 'Chrome Web Store' : STORE_LABEL[os]);
            }
            // The extension is a separate product: not a Google Ads conversion
            if (noApp) a.removeAttribute('onclick');
        }
    }

    function storeKind(href) {
        if (href.indexOf('apps.microsoft.com') !== -1) return 'ms';
        if (href.indexOf('get.microsoft.com/installer/download') !== -1) return 'installer';
        if (href.indexOf('apps.apple.com') !== -1) {
            return href.indexOf('platform=mac') !== -1 ? 'mac' : 'ios';
        }
        if (href.indexOf('play.google.com/store/apps') !== -1) return 'play';
        if (href.indexOf('chromewebstore.google.com/detail/') !== -1) return 'cws';
        return '';
    }

    // Adds the store's own campaign params to a store URL. Exported below,
    // because js/landing.js re-points the homepage CTAs to the visitor's store
    // after this script has run — it has to re-stamp what it rewrites, or the
    // main button on the site loses its attribution entirely.
    function stampStoreUrl(href) {
        var kind = storeKind(href || '');
        if (!kind) return href;
        try {
            var u = new URL(href, location.origin);
            if (kind === 'ms' || kind === 'installer') {
                u.searchParams.set('cid', msCid);
            } else if (kind === 'cws') {
                if (!u.searchParams.has('utm_campaign')) {
                    u.searchParams.set('utm_source', playSource);
                    u.searchParams.set('utm_medium', playMedium);
                    u.searchParams.set('utm_campaign', cidToSet);
                }
            } else if (kind === 'play') {
                // Play Store install attribution rides on a single `referrer`
                // param holding a urlencoded utm string. Play Console needs
                // utm_source + utm_medium to attribute the install at all;
                // utm_campaign carries our per-page cid. Paid traffic passes
                // its own source/medium through so Play Console separates the
                // ad networks instead of filing them all as our referral.
                // Built through URLSearchParams: a raw `&` or `=` inside a
                // campaign name would otherwise forge extra utm keys.
                if (!u.searchParams.has('referrer')) {
                    var ref = new URLSearchParams();
                    ref.set('utm_source', playSource);
                    ref.set('utm_medium', playMedium);
                    ref.set('utm_campaign', cidToSet);
                    u.searchParams.set('referrer', ref.toString());
                }
            } else {
                // Tag organic traffic too, not just links arrived at with a
                // ?utm_campaign — otherwise App Store Connect attributes every
                // organic install to "unknown", unlike MS and Play.
                if (!u.searchParams.has('ct')) {
                    u.searchParams.set('ct', appleCt);
                }
                // Без pt (Provider Token из App Store Connect) кампания в App
                // Analytics не регистрируется — один ct сам по себе не считается.
                if (!u.searchParams.has('pt')) {
                    u.searchParams.set('pt', APPLE_PT);
                    u.searchParams.set('mt', '8');
                }
            }
            return u.toString();
        } catch (e) {
            return href; /* malformed URL — leave it alone */
        }
    }
    window.lsStampStoreUrl = stampStoreUrl;
    // js/landing.js reads this to decide what the homepage CTA points at.
    window.lsInstallerVariant = abVariant;

    // The download grid is authored Windows-first — right for the crawler and
    // for most visitors, but it leaves an Android visitor scanning past three
    // badges they cannot install from. Put their own store first, using CSS
    // `order` rather than moving nodes: the DOM stays as authored, so the
    // reading order and what a crawler sees do not change. Runs on the 16
    // homepages and on pricing.html, which share this markup.
    var OS_KIND = { win: 'ms', mac: 'mac', ios: 'ios', android: 'play' };
    // Same vendor, same account: on either Apple platform the other one is the
    // likeliest second choice.
    var KIND_SIBLING = { ios: 'mac', mac: 'ios' };
    function orderStoreCards() {
        var want = OS_KIND[detectOS()];
        var cards = document.querySelectorAll('.stores .store');
        for (var i = 0; i < cards.length; i++) {
            var link = cards[i].querySelector('a[href]');
            if (!link) continue;
            var kind = storeKind(link.getAttribute('href') || '');
            if (!kind) continue;
            cards[i].style.order = kind === want ? '-2'
                : (kind === KIND_SIBLING[want] ? '-1' : '0');
        }
    }

    var CLICK_GOAL = {
        ms: 'store_click_windows', mac: 'store_click_mac',
        ios: 'store_click_ios', play: 'store_click_android', cws: 'store_click_chrome'
    };
    var GA4_STORE = {
        ms: 'microsoft', mac: 'mac_app_store', ios: 'app_store', play: 'google_play',
        cws: 'chrome_web_store'
    };
    // The store is read off the href at click time, not at bind time: a link
    // bound as Microsoft may since have been re-pointed at another store.
    // The installer is not a store page, so it gets its own goal and event
    // and leaves store_click_* to the links that really open a store.
    function onStoreClick() {
        var kind = storeKind(this.href || '');
        if (!kind) return;
        if (kind === 'installer') {
            reachGoal('installer_download', { cid: msCid, ab_variant: abVariant || '' });
            ga4InstallerDownload(this.href);
            return;
        }
        // The extension is a separate product: keep it out of the app's "any store" goal.
        if (kind !== 'cws') reachGoal('store_click_any', abParams);
        reachGoal(CLICK_GOAL[kind], abParams);
        ga4StoreClick(GA4_STORE[kind], this.href);
    }

    function instrumentLinks(selector, noAdsConversion) {
        var links = document.querySelectorAll(selector);
        for (var i = 0; i < links.length; i++) {
            var a = links[i];
            a.href = stampStoreUrl(a.href);
            if (!noAdsConversion && typeof gtag_report_conversion === 'function' && !a.getAttribute('onclick')) {
                a.setAttribute('onclick', 'return gtag_report_conversion(this.href);');
            }
            a.addEventListener('click', onStoreClick);
        }
    }

    function instrument() {
        // Must run first: the stamping below is per store, so the CTA has to
        // already point at its final store.
        routeStoreCta();

        instrumentLinks('a[href*="apps.microsoft.com"]');
        instrumentLinks('a[href*="get.microsoft.com/installer/download"]');
        instrumentLinks('a[href*="apps.apple.com"]');
        instrumentLinks('a[href*="play.google.com/store/apps"]');
        instrumentLinks('a[href*="chromewebstore.google.com/detail/"]', true);

        orderStoreCards();

        var tvTriggers = document.querySelectorAll('[data-bs-target="#tvModal"]');
        for (var m = 0; m < tvTriggers.length; m++) {
            tvTriggers[m].addEventListener('click', function () {
                reachGoal('tv_interest');
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', instrument);
    } else {
        instrument();
    }
})();
