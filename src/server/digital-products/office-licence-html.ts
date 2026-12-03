import { OFFICE_EDITION_DETAILS, type OfficeVariant } from "@/lib/digital-products/office-catalog";
import { formatLicenceCode, OFFICE_CODE_FORMAT } from "@/lib/digital-products/licence-code-format";
import {
  EXCEL_LOGO_DATA_URI,
  OFFICE_LOGO_DATA_URI,
  POWERPOINT_LOGO_DATA_URI,
  WORD_LOGO_DATA_URI,
} from "@/server/digital-products/assets/office-logos";
import { TECHNO_SMART_LOGO_DATA_URI } from "@/server/digital-products/assets/techno-smart-logo";
import {
  escapeHtml,
  formatFrenchDate,
  websiteHref,
  websiteLabel,
  type LicenceSellerBranding,
} from "@/server/digital-products/kaspersky-licence-html";

/**
 * Server-side HTML for the Office Pro Plus 2021 licence document (A4, French).
 * Ported from the Techno Smart reference document
 * ("licence-office-2021-techno-smart.html"): same product header, key card,
 * licence information, activation conditions, official download, 6 installation
 * steps, troubleshooting, Microsoft links and support banner.
 *
 * Differences with the reference: the product key is printed (no input field,
 * script, toolbar or logo editor), the activation region / use-before date are
 * injected, the seller contacts come from the company settings, and the blurred
 * shadow behind the app icons is a border (Apple PDF viewers draw it as a grey
 * box). One key page per product key, then a single installation page. Every
 * dynamic value is HTML-escaped.
 */

export type OfficeLicenceDocumentInput = {
  variant: OfficeVariant;
  codes: string[];
  activationRegion?: string | null;
  /** YYYY-MM-DD */
  useBefore?: string | null;
  seller: LicenceSellerBranding;
};

const CSS = `
  :root{
    --ink:#101114;--ink-2:#3a3d45;--muted:#6b707c;--line:#e7e8ec;--paper:#fff;
    --ts-blue:#5170FF;--ts-blue-soft:#eef1ff;
    --o1:#C8102E;--o2:#E0401C;--o3:#F26B1D;--o4:#F9A11B;
    --grad:linear-gradient(120deg,var(--o1) 0%,var(--o2) 35%,var(--o3) 70%,var(--o4) 100%);
    --font:"Segoe UI Variable Display","Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,"Helvetica Neue",Roboto,Arial,sans-serif;
    --mono:"Cascadia Mono","Consolas","SFMono-Regular","Roboto Mono","DejaVu Sans Mono","Courier New",monospace;
  }
  @page{size:A4;margin:0}
  *{box-sizing:border-box}
  html,body{margin:0;padding:0;background:#fff}
  body{color:var(--ink);font-family:var(--font);font-size:10pt;line-height:1.45;
    -webkit-font-smoothing:antialiased;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  a{color:var(--ts-blue);text-decoration:none}
  h1,h2,h3{margin:0;line-height:1.15;font-weight:600;letter-spacing:-.01em}
  p{margin:0}
  .site{color:inherit}
  /* Feuilles A4 */
  .sheet{position:relative;width:210mm;height:297mm;background:var(--paper);overflow:hidden;padding:12mm 14mm 18mm;
    display:flex;flex-direction:column;
    break-after:page;page-break-after:always;break-inside:avoid}
  .sheet:last-child{break-after:auto;page-break-after:auto}
  .sheet > *{flex-shrink:0}
  .sheet::before{content:"";position:absolute;left:0;right:0;top:0;height:5px;background:var(--grad)}
  .sheet-head{display:flex;align-items:center;justify-content:space-between;padding-bottom:8px;border-bottom:1px solid var(--line);margin-bottom:6mm}
  .sheet-head img{height:17px;width:auto;display:block}
  .sheet-head .brand-text{font-size:12.5pt;font-weight:700;line-height:17px}
  .sheet-head .meta{font-size:8pt;letter-spacing:.14em;text-transform:uppercase;color:var(--muted)}
  .sheet-head .meta b{color:var(--ink)}
  .sheet-foot{position:absolute;left:14mm;right:14mm;bottom:8mm;display:flex;justify-content:space-between;gap:10px;font-size:7.4pt;color:var(--muted);
    border-top:1px solid var(--line);padding-top:5px}
  .sheet-foot .dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--ts-blue);margin:0 6px 1px;vertical-align:middle}
  .section-title{display:flex;align-items:center;gap:9px;margin-bottom:3.5mm}
  .section-title h2{font-size:13.5pt;font-weight:700}
  .section-title .num{font:700 7.5pt/1 var(--font);color:#fff;background:var(--ink);border-radius:999px;padding:5px 8px;letter-spacing:.08em}
  /* Logos */
  .logo-slot{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:none}
  .logo-slot img{max-width:100%;max-height:100%;object-fit:contain;display:block}
  /* Page 1 – en-tête produit */
  .hero{position:relative;display:flex;align-items:center;justify-content:space-between;gap:6mm;border-radius:18px;overflow:hidden;
    padding:6mm 7mm;margin-bottom:5mm;background:#fff;border:1px solid var(--line)}
  .hero .art{position:absolute;right:0;top:0;bottom:0;width:62%;pointer-events:none}
  .hero-copy{position:relative;display:flex;align-items:center;gap:5mm}
  .hero-copy .slot-office{width:58px;height:58px}
  .hero-copy small{display:block;font-size:10pt;font-weight:600;color:var(--ink-2)}
  .hero-copy h1{font-size:23pt;font-weight:300;letter-spacing:-.02em;line-height:1.05}
  .hero-copy h1 b{font-weight:700;color:var(--o2);white-space:nowrap}
  .hero-copy .sub{font-size:9.5pt;color:var(--ink-2);margin-top:1.5mm}
  .hero-apps{position:relative;display:flex;gap:3mm;background:rgba(255,255,255,.95);border-radius:14px;padding:3mm 3.5mm;border:1px solid rgba(16,17,20,.08)}
  .hero-apps figure{margin:0;display:flex;flex-direction:column;align-items:center;gap:4px;width:17mm}
  .hero-apps .logo-slot{width:40px;height:40px}
  .hero-apps figcaption{font-size:7.8pt;font-weight:600;color:var(--ink-2)}
  /* Carte clé */
  /* Fond et bordure dégradée dessinés en SVG : en CSS, Chromium les imprime en image (≈120 Ko). */
  .keycard{position:relative;border-radius:16px;padding:calc(4.5mm + 1.5px) calc(6mm + 1.5px);margin-bottom:5mm;color:#fff;overflow:hidden;background:#15171c}
  .keycard > .kc-bg{position:absolute;left:0;top:0;width:100%;height:100%;display:block}
  .keycard > .kc-bg .kc-in{x:1.5px;y:1.5px;width:calc(100% - 3px);height:calc(100% - 3px);rx:14.5px}
  .keycard > :not(.kc-bg){position:relative}
  .keycard-top{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:3mm}
  .keycard-top .label{display:flex;align-items:center;gap:8px;font-size:8pt;letter-spacing:.16em;text-transform:uppercase;font-weight:700}
  .keycard-top .label svg{width:17px;height:17px}
  .keystatus{font-size:8pt;font-weight:600;padding:4px 10px;border-radius:999px;background:rgba(255,255,255,.08);color:#c9ccd6;display:inline-flex;align-items:center;gap:6px}
  .keystatus i{width:7px;height:7px;border-radius:50%;background:#8a8f9c}
  .keystatus.ok{background:rgba(31,157,85,.18);color:#7ee2a8}
  .keystatus.ok i{background:#3ddc84}
  .keyfield .print-key{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.16);border-radius:12px;color:#fff;
    font:600 18pt/1.2 var(--mono);letter-spacing:.08em;text-align:center;padding:11px 8px}
  .keycard .note{font-size:8.2pt;color:#b9bdc8;margin-top:2.5mm}
  .keycard .note b{color:#fff}
  /* Informations produit / licence */
  .info{display:grid;grid-template-columns:1fr 1fr;gap:0 8mm;border:1px solid var(--line);border-radius:14px;padding:3mm 5mm;margin-bottom:5mm}
  .info dl{margin:0;display:grid;grid-template-columns:auto 1fr;column-gap:10px;font-size:8.8pt}
  .info dt{color:var(--muted);padding:4px 0;border-bottom:1px dashed var(--line);white-space:nowrap}
  .info dd{margin:0;padding:4px 0;text-align:right;font-weight:600;border-bottom:1px dashed var(--line);overflow-wrap:anywhere}
  .info dl > :nth-last-child(-n+2){border-bottom:0}
  .info h3{grid-column:auto;font-size:7.8pt;letter-spacing:.14em;text-transform:uppercase;color:var(--muted);font-weight:700;margin:1mm 0 1mm;display:flex;align-items:center;gap:7px}
  .info h3::before{content:"";width:12px;height:3px;border-radius:2px;background:var(--grad)}
  .info .col + .col h3::before{background:var(--ts-blue)}
  /* Conditions */
  .conditions{list-style:none;margin:0 0 5mm;padding:0;display:grid;grid-template-columns:1fr 1fr;gap:2mm}
  .cond{display:grid;grid-template-columns:24px 1fr;gap:3mm;align-items:center;padding:2.2mm 3.5mm;border:1px solid var(--line);border-radius:10px}
  .cond.wide{grid-column:1 / -1}
  .cond .ci{width:24px;height:24px;border-radius:7px;display:grid;place-items:center;background:#fff4ee;color:var(--o2)}
  .cond .ci svg{width:14px;height:14px}
  .cond.alert{border-color:rgba(200,16,46,.28);background:#fdf5f6}
  .cond.alert .ci{background:var(--o1);color:#fff}
  .cond p{font-size:8.6pt;line-height:1.4}
  .cond a{word-break:break-all;font-weight:600}
  /* Téléchargement */
  .download{position:relative;display:grid;grid-template-columns:auto 1fr;gap:4mm;align-items:center;border-radius:16px;overflow:hidden;
    padding:4.5mm 5.5mm;color:#fff;background:var(--grad)}
  .download .fi{width:38px;height:44px}
  .download small{display:block;font-size:7.5pt;letter-spacing:.14em;text-transform:uppercase;font-weight:700;opacity:.85}
  .download h3{font-size:12pt;font-weight:700;margin:.8mm 0}
  .download .url{font:500 7.6pt/1.35 var(--mono);word-break:break-all;color:#fff;opacity:.95}
  /* Page 2 – étapes */
  .steps{display:grid;grid-template-columns:repeat(3,1fr);gap:3.5mm;margin-bottom:6mm}
  .step{border:1px solid var(--line);border-radius:14px;overflow:hidden;display:flex;flex-direction:column}
  .step .illu{position:relative;height:30mm;background:linear-gradient(160deg,#fbfbfd,#f1f2f6);border-bottom:1px solid var(--line);display:grid;place-items:center}
  .step .illu svg{height:25mm;width:auto;max-width:92%}
  .step .badge{position:absolute;left:3mm;top:3mm;font:700 7pt/1 var(--font);color:#fff;background:var(--grad);padding:5px 8px;border-radius:999px;letter-spacing:.06em}
  .step .body{padding:3mm 3.5mm 3.5mm}
  .step h3{font-size:10pt;font-weight:700;margin-bottom:1mm}
  .step p{font-size:8.3pt;line-height:1.42;color:var(--ink-2)}
  .path{font-weight:600;color:var(--ink)}
  /* Dépannage */
  .faq{display:grid;grid-template-columns:1fr 1fr;gap:2.5mm;margin-bottom:4mm}
  .faq div{border:1px solid var(--line);border-radius:10px;padding:2.6mm 3.5mm}
  .faq h3{font-size:9pt;font-weight:700;display:flex;gap:7px;align-items:flex-start;margin-bottom:1mm}
  .faq h3::before{content:"";flex:none;width:7px;height:7px;margin-top:4px;border-radius:2px;background:var(--grad);transform:rotate(45deg)}
  .faq p{font-size:8.2pt;line-height:1.42;color:var(--ink-2)}
  .links{display:grid;grid-template-columns:repeat(3,1fr);gap:2mm;margin-bottom:5mm}
  .links a{display:flex;align-items:center;gap:8px;padding:2.3mm 3mm;border:1px solid var(--line);border-radius:9px;color:var(--ink);font-size:8.3pt;font-weight:600;line-height:1.2}
  .links a svg{width:14px;height:14px;flex:none;color:var(--ts-blue)}
  /* Support */
  .support{position:relative;display:flex;align-items:center;justify-content:space-between;gap:6mm;border-radius:16px;padding:5mm 6.5mm;overflow:hidden;
    background:radial-gradient(130% 160% at 0% 0%,#6b86ff 0%,#5170FF 45%,#3c57e6 100%);color:#fff}
  .support small{display:block;font-size:7.5pt;letter-spacing:.14em;text-transform:uppercase;font-weight:700;opacity:.85}
  .support .mail{display:inline-flex;align-items:center;gap:10px;margin-top:1.5mm;font-size:17pt;font-weight:700;color:#fff}
  .support .mail svg{width:24px;height:24px}
  .support .web{text-align:right;font-size:8.6pt;opacity:.92}
  .support .web b{display:block;font-size:13pt;opacity:1}
  .support .rings{position:absolute;right:-18mm;bottom:-30mm;width:75mm;opacity:.16;pointer-events:none}
  .support > div{min-width:0}
  .support .mail{overflow-wrap:anywhere}
  .support .mail.long{font-size:11pt}
  .support .mail svg{flex:none}
  /* Page clé avec zone d'activation / date limite */
  .compact .sheet-head{margin-bottom:4mm}
  .compact .hero,.compact .keycard,.compact .info,.compact .conditions{margin-bottom:3mm}
  .compact .hero{padding:4.5mm 7mm}
  .compact .section-title{margin-bottom:2.5mm}
  .compact .conditions{gap:1.5mm}
  .compact .cond{padding:1.3mm 3.5mm}
  .compact .download{padding:3.5mm 5.5mm}
`;

function isTechnoSmart(seller: LicenceSellerBranding) {
  return seller.name.trim().toLowerCase().replace(/[\s_-]+/g, " ") === "techno smart";
}

function brandMark(seller: LicenceSellerBranding) {
  return isTechnoSmart(seller)
    ? `<img src="${TECHNO_SMART_LOGO_DATA_URI}" alt="${escapeHtml(seller.name)}" width="760" height="76">`
    : `<span class="brand-text">${escapeHtml(seller.name)}</span>`;
}

function siteLink(seller: LicenceSellerBranding) {
  return seller.website
    ? `<a class="site" href="${escapeHtml(websiteHref(seller.website))}">${escapeHtml(websiteLabel(seller.website))}</a>`
    : "";
}

/** Extra rows of the information card (only the details the order carries). */
function rows(items: Array<[string, string]>) {
  return items
    .map(([label, value]) => `\n        <dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`)
    .join("");
}

function buildKeyPage(input: OfficeLicenceDocumentInput, code: string, index: number, pageCount: number) {
  const { seller } = input;
  const details = OFFICE_EDITION_DETAILS[input.variant.edition];
  const site = siteLink(seller);
  const productRows: Array<[string, string]> = [];
  const licenceRows: Array<[string, string]> = [];
  if (input.codes.length > 1) productRows.push(["Clé", `${index + 1} / ${input.codes.length}`]);
  if (input.activationRegion) productRows.push(["Zone d’activation", input.activationRegion]);
  const date = formatFrenchDate(input.useBefore);
  if (date) licenceRows.push(["À activer avant le", date]);
  const compact = Boolean(input.activationRegion || date);
  return `
<section class="sheet${compact ? " compact" : ""}" aria-label="Licence ${escapeHtml(details.fullName)}">
  <header class="sheet-head">
    ${brandMark(seller)}
    <div class="meta">Licence numérique${site ? ` · <b>${site}</b>` : ""}</div>
  </header>

  <div class="hero">
    <svg class="art" viewBox="0 0 400 200" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="rg1-${index}" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#C8102E"></stop><stop offset=".45" stop-color="#E0401C"></stop><stop offset="1" stop-color="#F9A11B"></stop></linearGradient>
        <linearGradient id="rg2-${index}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F26B1D"></stop><stop offset="1" stop-color="#C8102E"></stop></linearGradient>
      </defs>
      <path d="M120 200 C 190 130, 260 110, 400 100 L400 200 Z" fill="url(#rg2-${index})"></path>
      <path d="M40 200 C 120 110, 230 40, 400 10 L400 100 C 270 112, 200 140, 150 200 Z" fill="url(#rg1-${index})"></path>
      <circle cx="330" cy="60" r="70" fill="none" stroke="#fff" stroke-opacity=".3" stroke-width="1.2"></circle>
    </svg>
    <div class="hero-copy">
      <span class="logo-slot slot-office">
        <img alt="Microsoft Office" src="${OFFICE_LOGO_DATA_URI}"></span>
      <div>
        <small>Microsoft Office</small>
        <h1>Professionnel <b>Plus 2021</b></h1>
        <p class="sub">Licence numérique · 1 PC</p>
      </div>
    </div>
    <div class="hero-apps" aria-label="Applications">
      <figure><span class="logo-slot"><img alt="Microsoft Word" src="${WORD_LOGO_DATA_URI}"></span><figcaption>Word</figcaption></figure>
      <figure><span class="logo-slot"><img alt="Microsoft Excel" src="${EXCEL_LOGO_DATA_URI}"></span><figcaption>Excel</figcaption></figure>
      <figure><span class="logo-slot"><img alt="Microsoft PowerPoint" src="${POWERPOINT_LOGO_DATA_URI}"></span><figcaption>PowerPoint</figcaption></figure>
    </div>
  </div>

  <div class="keycard">
    <svg class="kc-bg" aria-hidden="true">
      <defs>
        <linearGradient id="kc-stroke-${index}" x1="0" y1="0" x2="1" y2=".35"><stop offset="0" stop-color="#C8102E"/><stop offset=".35" stop-color="#E0401C"/><stop offset=".7" stop-color="#F26B1D"/><stop offset="1" stop-color="#F9A11B"/></linearGradient>
        <radialGradient id="kc-fill-${index}" cx="1" cy="0" r="1.25"><stop offset="0" stop-color="#2b2f3a"/><stop offset=".55" stop-color="#15171c"/><stop offset="1" stop-color="#0e0f12"/></radialGradient>
      </defs>
      <rect width="100%" height="100%" rx="16" fill="url(#kc-stroke-${index})"/>
      <rect class="kc-in" fill="url(#kc-fill-${index})"/>
    </svg>
    <div class="keycard-top">
      <div class="label">
        <svg viewBox="0 0 24 24" fill="none" stroke="#F9A11B" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"></circle><path d="m10.7 12.3 9.3-9.3M16 7l3 3M14 9l2 2"></path></svg>
        Clé de produit
      </div>
      <span class="keystatus ok"><i></i><span>Clé complète · ${OFFICE_CODE_FORMAT.length} / ${OFFICE_CODE_FORMAT.length}</span></span>
    </div>
    <div class="keyfield">
      <div class="print-key">${escapeHtml(formatLicenceCode(code, OFFICE_CODE_FORMAT))}</div>
    </div>
    <p class="note"><b>1 seule activation, sur 1 seul PC.</b> Gardez cette clé confidentielle.</p>
  </div>

  <div class="info">
    <div class="col">
      <h3>Produit</h3>
      <dl>
        <dt>Produit</dt><dd>${escapeHtml(details.fullName)}</dd>
        <dt>Appareils</dt><dd>1 PC (Windows)</dd>
        <dt>Langue</dt><dd>Français</dd>${rows(productRows)}
      </dl>
    </div>
    <div class="col">
      <h3>Licence</h3>
      <dl>
        <dt>Type</dt><dd>Clé de produit numérique</dd>
        <dt>Activation</dt><dd>En ligne, 1 seule fois</dd>
        <dt>Validité de la clé</dt><dd>72 heures après réception</dd>${rows(licenceRows)}
      </dl>
    </div>
  </div>

  <div class="section-title"><span class="num">01</span><h2>Conditions d'activation</h2></div>
  <ul class="conditions">
    <li class="cond"><span class="ci"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M2 9a15 15 0 0 1 20 0"></path><circle cx="12" cy="19.5" r="1"></circle></svg></span>
      <p>Au cours de l'activation, votre ordinateur doit être <b>connecté à internet</b>.</p></li>
    <li class="cond"><span class="ci"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"></rect><path d="m8.5 12 2.5 2.5 4.5-5"></path></svg></span>
      <p>Votre Microsoft Office doit être sous la version <b>Professionnelle Plus 2021</b>.</p></li>
    <li class="cond wide"><span class="ci"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"></path><path d="m9 12 2 2 4-4"></path></svg></span>
      <p>Vous devez disposer d'une <b>version Microsoft Office officielle</b> (vous pouvez la télécharger à partir du site officiel de Microsoft&nbsp;: <a href="${details.downloadUrl}" rel="noopener">${details.downloadUrl}</a>).</p></li>
    <li class="cond alert"><span class="ci"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="m5.6 5.6 12.8 12.8"></path></svg></span>
      <p>Ce code <b>ne sera pas fonctionnel si vous disposez d'une version crackée ou piratée</b>.</p></li>
    <li class="cond alert"><span class="ci"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="12" rx="2"></rect><path d="M8 20h8M12 16v4"></path></svg></span>
      <p>Ce code est <b>valide pour un seul appareil</b>, il est strictement interdit de l'utiliser plus qu'une fois, sinon il sera bloqué par l'équipe Microsoft.</p></li>
    <li class="cond"><span class="ci"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg></span>
      <p>Vous devez utiliser le code d'activation <b>dès le moment de réception</b> pour des raisons de sécurité.</p></li>
    <li class="cond alert"><span class="ci"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"></circle><path d="M12 9v4l2.5 2M9 2h6"></path></svg></span>
      <p>Cette clé est <b>valide pendant 72 heures</b> suivant sa réception. Passé ce délai, elle ne pourra plus être activée.</p></li>
  </ul>

  <div class="download">
    <svg class="fi" viewBox="0 0 40 46" aria-hidden="true"><path d="M4 2h22l10 10v30a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" fill="#fff"></path><path d="M26 2v10h10" fill="#f3d2c4"></path><rect x="2" y="27" width="28" height="11" rx="2" fill="#C8102E"></rect><text x="16" y="35.3" text-anchor="middle" font-family="Arial,sans-serif" font-size="7.5" font-weight="700" fill="#fff">.IMG</text></svg>
    <div>
      <small>Téléchargement officiel Microsoft</small>
      <h3>ProPlus2021Retail.img — Français</h3>
      <a class="url" href="${details.downloadUrl}" rel="noopener">${details.downloadUrl}</a>
    </div>
  </div>

  <footer class="sheet-foot"><span>${escapeHtml(seller.name)}${site ? `<span class="dot"></span>${site}` : ""}</span><span>Page ${index + 1} / ${pageCount}</span></footer>
</section>`;
}

function buildInstallPage(input: OfficeLicenceDocumentInput, pageCount: number) {
  const { seller } = input;
  const site = siteLink(seller);
  const contact = seller.email
    ? `<a class="mail${seller.email.length > 32 ? " long" : ""}" href="mailto:${escapeHtml(seller.email)}?subject=Support%20Office%20Professionnel%20Plus%202021">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="m3 7 9 6 9-6"></path></svg>${escapeHtml(seller.email)}
      </a>`
    : "";
  return `
<section class="sheet" aria-label="Installation et activation">
  <header class="sheet-head">
    ${brandMark(seller)}
    <div class="meta">Installation &amp; activation${site ? ` · <b>${site}</b>` : ""}</div>
  </header>

  <svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="sg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F9A11B"></stop><stop offset=".5" stop-color="#E0401C"></stop><stop offset="1" stop-color="#C8102E"></stop></linearGradient></defs></svg>

  <div class="section-title"><span class="num">02</span><h2>Installation et activation</h2></div>
  <div class="steps">
    <article class="step">
      <div class="illu"><span class="badge">1</span>
        <svg viewBox="0 0 220 120" aria-hidden="true"><rect x="40" y="14" width="120" height="78" rx="8" fill="#fff" stroke="#d9dce3" stroke-width="2"></rect><rect x="48" y="22" width="104" height="58" rx="4" fill="#f4f5f8"></rect><path d="M84 104h32M100 92v12" stroke="#c3c7d0" stroke-width="3" stroke-linecap="round"></path><g transform="translate(100 51)" fill="none" stroke="url(#sg)" stroke-width="5" stroke-linecap="round"><path d="M-24 -6a34 34 0 0 1 48 0"></path><path d="M-14 4a20 20 0 0 1 28 0"></path></g><circle cx="100" cy="64" r="4.5" fill="#E0401C"></circle><g transform="translate(170 72)"><circle r="20" fill="#5170FF"></circle><path d="M-7 -5h14M-5 -5v13h10V-5M-2 -9h4" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"></path></g></svg>
      </div>
      <div class="body"><h3>Préparer le PC</h3><p>Connectez le PC à Internet. Désinstallez toute autre version d'Office ou de Microsoft&nbsp;365, puis redémarrez.</p></div>
    </article>
    <article class="step">
      <div class="illu"><span class="badge">2</span>
        <svg viewBox="0 0 220 120" aria-hidden="true"><rect x="30" y="12" width="160" height="96" rx="9" fill="#fff" stroke="#d9dce3" stroke-width="2"></rect><path d="M30 30h160" stroke="#e5e7ec" stroke-width="2"></path><circle cx="42" cy="21" r="3" fill="#E0401C"></circle><circle cx="52" cy="21" r="3" fill="#F9A11B"></circle><circle cx="62" cy="21" r="3" fill="#d9dce3"></circle><rect x="74" y="16" width="104" height="10" rx="5" fill="#f1f2f5"></rect><rect x="44" y="44" width="80" height="8" rx="4" fill="#e9ebf0"></rect><rect x="44" y="58" width="60" height="8" rx="4" fill="#f1f2f5"></rect><rect x="44" y="78" width="92" height="20" rx="10" fill="url(#sg)"></rect><path d="M60 83v10M55 89l5 5 5-5" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" fill="none"></path><rect x="72" y="86" width="52" height="4" rx="2" fill="#fff" opacity=".9"></rect><g transform="translate(160 66)"><path d="M-14 -22h18l10 10v30a3 3 0 0 1-3 3h-25a3 3 0 0 1-3-3v-37a3 3 0 0 1 3-3z" fill="#fff" stroke="#d9dce3" stroke-width="2"></path><rect x="-17" y="2" width="22" height="10" rx="2" fill="#5170FF"></rect><text x="-6" y="9.6" text-anchor="middle" font-family="Arial,sans-serif" font-size="7" font-weight="700" fill="#fff">IMG</text></g></svg>
      </div>
      <div class="body"><h3>Télécharger</h3><p>Téléchargez <b>ProPlus2021Retail.img</b> depuis le lien officiel Microsoft (page&nbsp;1).</p></div>
    </article>
    <article class="step">
      <div class="illu"><span class="badge">3</span>
        <svg viewBox="0 0 220 120" aria-hidden="true"><rect x="22" y="22" width="86" height="76" rx="8" fill="#fff" stroke="#d9dce3" stroke-width="2"></rect><path d="M22 38h86" stroke="#e5e7ec" stroke-width="2"></path><rect x="32" y="48" width="66" height="14" rx="4" fill="#eef1ff" stroke="#5170FF" stroke-width="1.5"></rect><rect x="37" y="52" width="8" height="6" rx="1.5" fill="#5170FF"></rect><rect x="50" y="53" width="40" height="4" rx="2" fill="#5170FF" opacity=".6"></rect><rect x="32" y="68" width="66" height="8" rx="4" fill="#f1f2f5"></rect><rect x="32" y="82" width="50" height="8" rx="4" fill="#f1f2f5"></rect><path d="M118 60h18" stroke="#c3c7d0" stroke-width="3" stroke-linecap="round" stroke-dasharray="2 6"></path><path d="M134 54l7 6-7 6" stroke="#c3c7d0" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"></path><g transform="translate(176 60)"><rect x="-28" y="-26" width="56" height="52" rx="10" fill="#fff" stroke="#d9dce3" stroke-width="2"></rect><circle r="16" fill="url(#sg)"></circle><circle r="5" fill="#fff"></circle></g></svg>
      </div>
      <div class="body"><h3>Ouvrir l'image</h3><p>Double-cliquez sur le fichier <b>.img</b> (ou clic droit › <b>Monter</b>)&nbsp;: un lecteur virtuel s'ouvre.</p></div>
    </article>
    <article class="step">
      <div class="illu"><span class="badge">4</span>
        <svg viewBox="0 0 220 120" aria-hidden="true"><rect x="34" y="16" width="152" height="88" rx="9" fill="#fff" stroke="#d9dce3" stroke-width="2"></rect><g transform="translate(70 54)"><circle r="17" fill="none" stroke="url(#sg)" stroke-width="5" stroke-dasharray="70 40" stroke-linecap="round"></circle></g><rect x="98" y="40" width="70" height="8" rx="4" fill="#e9ebf0"></rect><rect x="98" y="54" width="50" height="6" rx="3" fill="#f1f2f5"></rect><rect x="52" y="82" width="116" height="8" rx="4" fill="#f1f2f5"></rect><rect x="52" y="82" width="78" height="8" rx="4" fill="url(#sg)"></rect><g transform="translate(178 30)"><rect x="-18" y="-12" width="36" height="24" rx="6" fill="#5170FF"></rect><text y="4" text-anchor="middle" font-family="Arial,sans-serif" font-size="9" font-weight="700" fill="#fff">.exe</text></g></svg>
      </div>
      <div class="body"><h3>Installer</h3><p>Lancez <b>Setup.exe</b>, acceptez l'autorisation Windows («&nbsp;Oui&nbsp;») et attendez la fin de l'installation.</p></div>
    </article>
    <article class="step">
      <div class="illu"><span class="badge">5</span>
        <svg viewBox="0 0 220 120" aria-hidden="true"><rect x="24" y="14" width="172" height="92" rx="10" fill="#fff" stroke="#d9dce3" stroke-width="2"></rect><rect x="38" y="26" width="90" height="8" rx="4" fill="#e9ebf0"></rect><g fill="#f4f5f8" stroke="#5170FF" stroke-width="1.5"><rect x="38" y="46" width="26" height="18" rx="4"></rect><rect x="68" y="46" width="26" height="18" rx="4"></rect><rect x="98" y="46" width="26" height="18" rx="4"></rect><rect x="128" y="46" width="26" height="18" rx="4"></rect><rect x="158" y="46" width="26" height="18" rx="4"></rect></g><g fill="#5170FF" font-family="Consolas,monospace" font-size="8.5" font-weight="700" text-anchor="middle"><text x="51" y="58.5">•••••</text><text x="81" y="58.5">•••••</text><text x="111" y="58.5">•••••</text><text x="141" y="58.5">•••••</text><text x="171" y="58.5">•••••</text></g><rect x="120" y="78" width="64" height="18" rx="9" fill="url(#sg)"></rect><text x="152" y="90.5" text-anchor="middle" font-family="Arial,sans-serif" font-size="8.5" font-weight="700" fill="#fff">Activer</text><rect x="38" y="82" width="60" height="8" rx="4" fill="#f1f2f5"></rect></svg>
      </div>
      <div class="body"><h3>Saisir la clé</h3><p>Ouvrez Word, choisissez de saisir une clé de produit et collez les 25 caractères. Sinon&nbsp;: <span class="path">Fichier › Compte › Activer le produit</span>.</p></div>
    </article>
    <article class="step">
      <div class="illu"><span class="badge">6</span>
        <svg viewBox="0 0 220 120" aria-hidden="true"><rect x="30" y="16" width="160" height="88" rx="10" fill="#fff" stroke="#d9dce3" stroke-width="2"></rect><rect x="30" y="16" width="44" height="88" rx="10" fill="#f6f7f9"></rect><rect x="40" y="30" width="24" height="6" rx="3" fill="#e1e3e8"></rect><rect x="40" y="42" width="24" height="6" rx="3" fill="#5170FF" opacity=".75"></rect><rect x="40" y="54" width="24" height="6" rx="3" fill="#e1e3e8"></rect><rect x="88" y="30" width="60" height="8" rx="4" fill="#e9ebf0"></rect><rect x="88" y="46" width="88" height="34" rx="8" fill="#effaf3" stroke="#1f9d55" stroke-width="1.5"></rect><circle cx="104" cy="63" r="9" fill="#1f9d55"></circle><path d="m99.5 63 3 3 6-6" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"></path><rect x="118" y="56" width="50" height="6" rx="3" fill="#1f9d55" opacity=".7"></rect><rect x="118" y="66" width="38" height="5" rx="2.5" fill="#1f9d55" opacity=".35"></rect><rect x="88" y="88" width="56" height="6" rx="3" fill="#f1f2f5"></rect></svg>
      </div>
      <div class="body"><h3>Vérifier</h3><p><span class="path">Fichier › Compte</span> doit afficher «&nbsp;Produit activé&nbsp;» et Office Professionnel Plus&nbsp;2021.</p></div>
    </article>
  </div>

  <div class="section-title"><span class="num">03</span><h2>Dépannage</h2></div>
  <div class="faq">
    <div><h3>La clé est refusée</h3><p>Vérifiez la saisie et que la version installée est bien Professionnel Plus 2021 (Fichier › Compte).</p></div>
    <div><h3>Une autre version d'Office est installée</h3><p>Désinstallez toutes les versions d'Office, redémarrez, puis reprenez à l'étape 3.</p></div>
    <div><h3>Le fichier .img ne s'ouvre pas</h3><p>Vérifiez que le téléchargement est terminé, puis clic droit › Monter.</p></div>
    <div><h3>L'activation échoue</h3><p>Vérifiez la connexion Internet, désactivez VPN ou proxy, puis réessayez.</p></div>
  </div>
  <div class="links">
    <a href="https://support.microsoft.com/fr-fr/office/activer-office-5bd38f38-db92-448b-a982-ad170b1e187e" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"></circle><path d="m10.7 12.3 9.3-9.3M16 7l3 3"></path></svg>Activer Office</a>
    <a href="https://support.microsoft.com/fr-fr/office/obtenir-de-l-aide-pour-installer-office-2021-2019-ou-2016-ba1a31d9-8782-450a-9379-bced61dabc1f" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"></path><path d="m7 10 5 5 5-5"></path><path d="M5 21h14"></path></svg>Aide à l'installation</a>
    <a href="https://support.microsoft.com/fr-FR/Office/lifecycle/officeinstall/troubleshoot-installing-office" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"></path></svg>Problèmes d'installation</a>
    <a href="https://support.microsoft.com/fr-fr/office/9dd49b83-264a-477a-8fcc-2fdf5dbf61d8" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"></path></svg>Désinstaller Office</a>
    <a href="https://support.microsoft.com/fr-fr/office/d574cf0b-3ebc-42cf-9035-a3b837e0463c" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.01"></path></svg>FAQ Office 2021</a>
    <a href="https://support.microsoft.com/fr-fr/contactus" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>Support Microsoft</a>
  </div>

  <div class="support">
    <svg class="rings" viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="96" fill="none" stroke="#fff" stroke-width="2"></circle><circle cx="100" cy="100" r="66" fill="none" stroke="#fff" stroke-width="2"></circle><circle cx="100" cy="100" r="36" fill="none" stroke="#fff" stroke-width="2"></circle></svg>
    <div>
      <small>Service client ${escapeHtml(seller.name)}</small>
      ${contact}
    </div>
    ${site ? `<div class="web"><b>${site}</b></div>` : ""}
  </div>

  <footer class="sheet-foot"><span>${escapeHtml(seller.name)}${site ? `<span class="dot"></span>${site}` : ""}</span><span>Page ${pageCount} / ${pageCount}</span></footer>
</section>`;
}

export function buildOfficeLicenceHtml(input: OfficeLicenceDocumentInput): string {
  if (input.codes.length === 0) {
    throw new Error("A licence document needs at least one code");
  }
  const pageCount = input.codes.length + 1;
  const title = `Licence ${OFFICE_EDITION_DETAILS[input.variant.edition].fullName}`;
  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8">
  <meta name="referrer" content="no-referrer">
  <meta name="robots" content="noindex, nofollow">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; object-src 'none'">
  <title>${escapeHtml(title)}</title>
  <style>${CSS}</style>
</head>
<body>${input.codes.map((code, index) => buildKeyPage(input, code, index, pageCount)).join("")}${buildInstallPage(input, pageCount)}
</body>
</html>`;
}
