import { fontsInHtml, googleFontsUrl } from "./fonts.ts";
import { findLocale } from "./locales.ts";

/**
 * The page a screen is shown in. Previews, exports and the command-line
 * renderer all use this one document, so what people see is what they get.
 */

export type DocumentOptions = {
  html: string;
  width: number;
  height: number;
  /** Address of the Tailwind browser script. Only loaded for screens that use classes. */
  tailwindUrl: string | null;
  /** Saved language name or store code, for translated screens. */
  locale?: string | null;
  /** Shrinks the page for previews. */
  scale?: number;
  background?: string;
  head?: string;
  body?: string;
  /** Tells one page from another: it is in the ready message and in `__ff.frameId`. */
  frameId?: string;
  /** Lets only the scripts of this document run, whatever the screen holds. For pages that share an origin with an app. */
  nonce?: string;
  /** Target origin for the FF_READY postMessage. Defaults to "*" for srcdoc/opaque-origin iframes. */
  parentOrigin?: string;
  /** Allow external http(s) image URLs in the nonced CSP. Defaults to false (data: and blob: only). */
  allowExternalImages?: boolean;
  /** Font family names provided inline via @font-face; excluded from the Google Fonts stylesheet request. */
  excludeFonts?: string[];
};

/** Older screens are styled with Tailwind classes; new ones only use inline styles. */
export const usesClasses = (html: string): boolean => /\sclass\s*=\s*["'][^"']*[a-z]/i.test(html);

const RESET = `*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0}
html{line-height:1.5;-webkit-text-size-adjust:100%}
body{font-family:'Inter',ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;text-rendering:geometricPrecision;overflow:hidden}
h1,h2,h3,h4,h5,h6{margin:0;font-size:inherit;font-weight:inherit}
p,ul,ol,figure{margin:0;padding:0}
img,svg{display:block}
.ff-measuring [data-ff-textbox] *{translate:none!important;rotate:none!important;scale:none!important}
[data-ff-hold]{white-space:nowrap}
[data-ff-hold] *{white-space:normal}
[data-ff-even]:not([contenteditable]){text-wrap:wrap!important;padding-left:var(--ff-left)!important;padding-right:var(--ff-right)!important}`;

/**
 * Runs inside the page. Waits for styles, fonts and pictures, adapts the text
 * to the script, shrinks text that does not fit its box, then reports.
 * Written as plain JavaScript because it is sent to the frame as text.
 */
const RUNTIME = `(function(){
var cfg=__CONFIG__;
var pause=function(ms){return new Promise(function(done){setTimeout(done,ms)})};
var canvas=function(){return document.querySelector('[data-ff-canvas]')||document.querySelector('#ff-stage > div')||document.querySelector('#ff-stage > *')};
var ownText=function(el){for(var i=0;i<el.childNodes.length;i++){var n=el.childNodes[i];if(n.nodeType===3&&n.nodeValue.trim())return true}return false};
var textElements=function(scope){return Array.prototype.filter.call(scope.querySelectorAll('*'),function(el){return !(el instanceof SVGElement)&&ownText(el)})};

async function styled(){
  if(!cfg.tailwind)return true;
  var probe=document.getElementById('ff-probe');
  if(!probe){probe=document.createElement('i');probe.id='ff-probe';probe.style.cssText='position:absolute;visibility:hidden;pointer-events:none';document.body.appendChild(probe)}
  var size=100+Math.floor(Math.random()*8000);
  probe.className='max-w-['+size+'px]';
  for(var i=0;i<240;i++){
    if(getComputedStyle(probe).maxWidth===size+'px')return true;
    await pause(i<40?16:50);
  }
  return false;
}

function adaptScript(){
  var stage=canvas();
  document.documentElement.lang=cfg.locale?cfg.locale.tag:'en';
  if(!stage||!cfg.locale)return;
  textElements(stage).forEach(function(el){
    var css=getComputedStyle(el);
    if(cfg.locale.font&&css.fontFamily.indexOf(cfg.locale.font)===-1)el.style.fontFamily=css.fontFamily.replace(/, *(ui-sans-serif|system-ui|sans-serif|serif).*$/,'')+", '"+cfg.locale.font+"', sans-serif";
    if(cfg.locale.complex){el.style.letterSpacing='0';if(css.fontStyle==='italic')el.style.fontStyle='normal'}
    if(cfg.locale.breaks)el.style.wordBreak=cfg.locale.breaks;
    if(cfg.locale.rtl){el.dir='rtl';if(css.textAlign==='left')el.style.textAlign='right'}
  });
}

// Some fonts have letters of another shape for large text. Not every browser picks them by itself.
function shapeLetters(){
  var stage=canvas();
  if(!stage)return;
  textElements(stage).filter(function(el){return getComputedStyle(el).fontVariationSettings==='normal'}).forEach(function(el){
    el.style.fontVariationSettings='"opsz" '+Math.round(parseFloat(getComputedStyle(el).fontSize));
  });
}

async function fonts(){
  var stage=canvas();
  if(!stage||!document.fonts)return [];
  var wanted={};
  textElements(stage).forEach(function(el){
    var css=getComputedStyle(el);
    var key=css.fontStyle+' '+css.fontWeight+' 40px '+css.fontFamily;
    wanted[key]=(wanted[key]||'')+el.textContent.slice(0,120);
  });
  await Promise.race([Promise.all(Object.keys(wanted).map(function(key){return document.fonts.load(key,wanted[key]).catch(function(){})})),pause(9000)]);
  await Promise.race([document.fonts.ready,pause(3000)]);
  var missing=[];
  cfg.fonts.forEach(function(name){
    var loaded=false;
    document.fonts.forEach(function(face){if(face.family.replace(/["']/g,'')===name&&face.status==='loaded')loaded=true});
    if(!loaded)missing.push(name);
  });
  return missing;
}

async function pictures(){
  var broken=0;
  await Promise.all(Array.prototype.map.call(document.querySelectorAll('#ff-stage img'),async function(img){
    if(!img.getAttribute('src')){broken+=1;return}
    try{await Promise.race([img.decode(),pause(20000)])}catch(e){}
    if(!img.complete||!img.naturalWidth)broken+=1;
  }));
  return broken;
}

function shrinkable(box){
  return [box].concat(Array.prototype.slice.call(box.querySelectorAll('*'))).filter(function(el){
    if(el instanceof SVGElement||!el.textContent.trim())return false;
    // A size that someone set by hand stays, unless the text is a translation.
    if(!cfg.locale&&el.closest('[data-ff-fixed]'))return false;
    // A headline that is highlighted as a whole has no words of its own, they are all in the highlight.
    if(el.style.fontSize)return true;
    return ownText(el)&&(el===box||getComputedStyle(el).fontSize!==getComputedStyle(el.parentElement).fontSize);
  });
}

// A line can end right after words that are kept together. What touches them, like a comma, stays with them.
function hold(words){
  var line=words.parentElement,before=words.previousSibling,after=words.nextSibling;
  var head=before&&before.nodeType===3?/\\S*$/.exec(before.nodeValue)[0].length:0;
  var tail=after&&after.nodeType===3?/^\\S*/.exec(after.nodeValue)[0].length:0;
  if(line.hasAttribute('data-ff-hold')||!head&&!tail)return;
  if(tail)after.splitText(tail);
  if(head)before=before.splitText(before.nodeValue.length-head);
  var holder=document.createElement('span');
  holder.setAttribute('data-ff-hold','');
  line.insertBefore(holder,words);
  if(head)holder.appendChild(before);
  holder.appendChild(words);
  if(tail)holder.appendChild(after);
}

// Browsers disagree on even lines when some words are highlighted: Safari may not even them out at all,
// Firefox can break in the wrong place. So such a text gets the narrowest room here that takes no further line.
function even(line){
  var css=getComputedStyle(line),wrap=css.textWrapStyle||css.textWrap||line.getAttribute('style')||'';
  if(css.display!=='block'||wrap.indexOf('balance')===-1)return;
  var left=parseFloat(css.paddingLeft),right=parseFloat(css.paddingRight),full=line.clientWidth-left-right;
  var align=css.textAlign==='start'?(css.direction==='rtl'?'right':'left'):css.textAlign;
  var before=align==='center'?0.5:align==='right'?1:0;
  var set=function(room){
    line.style.setProperty('--ff-left',left+(full-room)*before+'px');
    line.style.setProperty('--ff-right',right+(full-room)*(1-before)+'px');
  };
  set(full);
  line.setAttribute('data-ff-even','');
  var height=line.offsetHeight,zoom=line.getBoundingClientRect().width/line.offsetWidth||1,all=document.createRange();
  all.selectNodeContents(line);
  var least=0,most=full;
  while(most-least>0.5){
    var room=(least+most)/2;
    set(room);
    if(line.offsetHeight<=height&&all.getBoundingClientRect().width/zoom<=room+0.5)most=room;else least=room;
  }
  set(most);
}

function fit(){
  var stage=canvas();
  if(!stage)return 1;
  var smallest=1;
  // Text that someone moved or turned still takes up its old place.
  document.documentElement.classList.add('ff-measuring');
  Array.prototype.forEach.call(stage.querySelectorAll('[data-ff-textbox]'),function(box){
    var parts=shrinkable(box).map(function(el){
      var size=parseFloat(el.getAttribute('data-ff-size'))||parseFloat(getComputedStyle(el).fontSize);
      return {el:el,size:size};
    });
    if(!parts.length)return;
    Array.prototype.forEach.call(box.querySelectorAll('[data-ff-even]'),function(el){el.removeAttribute('data-ff-even')});
    var apply=function(scale){parts.forEach(function(part){
      if(scale===1&&!part.el.hasAttribute('data-ff-size'))return;
      part.el.setAttribute('data-ff-size',String(part.size));
      part.el.style.fontSize=(Math.round(part.size*scale*100)/100)+'px';
      if(scale===1)part.el.removeAttribute('data-ff-size');
    })};
    apply(1);
    var limitW=box.clientWidth+2,limitH=box.clientHeight+Math.max(4,parts[0].size*0.08);
    var fits=function(){return box.scrollHeight<=limitH&&box.scrollWidth<=limitW};
    // Highlighted words stay on one line, unless a translation makes them too long for it.
    var kept=Array.prototype.slice.call(box.querySelectorAll('[data-ff-keep]'));
    kept.forEach(hold);
    var broken=function(el){
      var look=getComputedStyle(el);
      return el.offsetHeight>1.7*(parseFloat(look.lineHeight)||1.2*parseFloat(look.fontSize));
    };
    kept.forEach(function(el){el.style.display='inline-block'});
    if(kept.length&&(!fits()||kept.some(broken)))kept.forEach(function(el){el.style.display='inline'});
    var scale=1;
    while(!fits()&&scale>0.4){scale=Math.round((scale-0.025)*1000)/1000;apply(scale)}
    smallest=Math.min(smallest,scale);
    Array.prototype.forEach.call(box.querySelectorAll('h1,h2,h3,p'),function(el){if(el.firstElementChild)even(el)});
  });
  document.documentElement.classList.remove('ff-measuring');
  return smallest;
}

async function settle(){
  var report={type:'FF_READY',frameId:cfg.frameId,styled:await styled()};
  adaptScript();
  shapeLetters();
  var results=await Promise.all([fonts(),pictures()]);
  report.missingFonts=results[0];report.brokenImages=results[1];
  report.textScale=fit();
  await pause(0);
  return report;
}

window.__ff={frameId:cfg.frameId,settle:settle,fit:fit,canvas:canvas,configure:function(next){cfg=next}};
window.__ffReady=settle().then(function(report){
  window.__ffReport=report;
  try{if(window.parent!==window)window.parent.postMessage(report,cfg.parentOrigin||'*')}catch(e){}
  return report;
});
})();`;

const COMPLEX_SCRIPT_FONT = /^Noto (?:Sans (?!JP|KR|SC|TC|HK$).+|Nastaliq)/;

const buildContentPolicy = (nonce: string, allowExternalImages: boolean): string =>
  `default-src 'none'; script-src 'nonce-${escapeAttr(nonce)}'; style-src 'unsafe-inline' https://fonts.googleapis.com; ` +
  `font-src https://fonts.gstatic.com data:; img-src ${allowExternalImages ? "* " : ""}data: blob:; base-uri 'none'; form-action 'none'`;

const escapeAttr = (value: string): string => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export const runtimeConfig = ({ html, tailwindUrl, locale, frameId, parentOrigin }: DocumentOptions) => {
  const entry = locale ? findLocale(locale) : undefined;
  return {
    tailwind: Boolean(tailwindUrl) && usesClasses(html),
    fonts: fontsInHtml(html),
    frameId: frameId ?? "",
    parentOrigin: parentOrigin ?? "*",
    locale: entry
      ? {
          tag: entry.tag,
          rtl: Boolean(entry.rtl),
          font: entry.font ?? "",
          // Keeps words whole in scripts that have no spaces between them.
          breaks: entry.tag.startsWith("ja") ? "auto-phrase" : entry.tag.startsWith("ko") ? "keep-all" : "",
          complex: entry.font ? COMPLEX_SCRIPT_FONT.test(entry.font) || /JP|KR|SC|TC|HK/.test(entry.font) : false,
        }
      : null,
  };
};

/** The style sheet with every font a screen needs. */
export const screenFontsUrl = ({ html, locale, excludeFonts }: Pick<DocumentOptions, "html" | "locale" | "excludeFonts">): string | null => {
  const script = locale ? findLocale(locale)?.font : undefined;
  const skip = new Set((excludeFonts ?? []).map((name) => name.trim().toLowerCase()));
  const wanted = ["Inter", ...fontsInHtml(html), ...(script ? [script] : [])].filter((name) => !skip.has(name.trim().toLowerCase()));
  return wanted.length > 0 ? googleFontsUrl(wanted) : null;
};

export const buildScreenDocument = (options: DocumentOptions): string => {
  const { html, width, height, tailwindUrl, scale = 1, background = "#ffffff", head = "", body = "" } = options;
  const nonce = options.nonce ? ` nonce="${escapeAttr(options.nonce)}"` : "";
  const config = runtimeConfig(options);
  const fontUrl = screenFontsUrl(options);
  const stageStyle =
    `width:${width}px;height:${height}px;overflow:hidden;position:relative` +
    (scale !== 1 ? `;transform:scale(${scale});transform-origin:0 0` : "");
  return `<!doctype html>
<html lang="${escapeAttr(config.locale?.tag ?? "en")}">
<head>
<meta charset="utf-8">
${options.nonce ? `<meta http-equiv="Content-Security-Policy" content="${buildContentPolicy(options.nonce, Boolean(options.allowExternalImages))}">` : ""}
<meta name="viewport" content="width=${width}">
<style>${RESET}
body{background:${background}}</style>
${fontUrl ? `<link rel="preconnect" href="https://fonts.googleapis.com" crossorigin><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${escapeAttr(fontUrl)}" crossorigin="anonymous">` : ""}
${config.tailwind ? `<script${nonce} src="${escapeAttr(tailwindUrl!)}"></script>` : ""}
${head}
</head>
<body>
<div id="ff-stage" style="${stageStyle}">${html}</div>
<script${nonce}>${RUNTIME.replace("__CONFIG__", () => JSON.stringify(config).replace(/</g, "\\u003c"))}</script>
${body}
</body>
</html>`;
};

export type ReadyReport = {
  type: "FF_READY";
  frameId: string;
  styled: boolean;
  missingFonts: string[];
  brokenImages: number;
  /** 1 when all text fits at its design size. */
  textScale: number;
};
