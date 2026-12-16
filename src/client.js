import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output, Quality, StreamTarget, WebMOutputFormat, getFirstEncodableVideoCodec } from 'mediabunny';
import { DEFAULT, PRESETS } from './defaults.js';

const $ = (id) => document.getElementById(id);
const clone = (v) => JSON.parse(JSON.stringify(v));
const pretty = (v) => JSON.stringify(v, null, 2);
const names = ['category', 'tag', 'headline', 'description'];
let config = clone(DEFAULT), activePreset = 'classic', file, videoURL, overlayURL, resultURL;
let timer, revision = 0, valid = false, busy = false, dirty = false, contentDirty = false;
let conversion = null, activeXHR = null, progressPoll = null, helper = false, currentMode = 'auto', usingHelperExport = false, cancelRequested = false;
let cachedOverlayKey = '', cachedOverlayCanvas = null;
const headers = { 'X-Reel-Studio': '1', 'Content-Type': 'application/json' };

function status(message, error = false) { $('status').textContent = message; $('status').classList.toggle('error', error); }
function buttons() {
  const invalid = [...document.querySelectorAll('input[type=number]')].some((el) => el.value === '' || !el.validity.valid);
  $('export').disabled = busy || !file || !valid || dirty || contentDirty || invalid;
  $('overlay-export').disabled = busy || !valid || dirty || contentDirty || invalid;
}
function setBusy(value, cancellable = false) { busy = value; buttons(); $('progress-wrap').hidden = !value; $('export-cancel').hidden = !value || !cancellable; if (!value && progressPoll) { clearInterval(progressPoll); progressPoll=null; } }
function updateExportLabel() { $('export').firstChild.textContent = currentMode === 'webm' ? 'Export WebM ' : 'Export MP4 '; }
function setProgress(value, message) {
  const p = $('progress');
  if (value == null) p.removeAttribute('value'); else p.value = Math.max(0, Math.min(100, value));
  $('progress-label').textContent = message || '';
}
function sync() { if (!dirty) $('json-editor').value = pretty(config); }
function merge(base, patch, prefix = '') {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error(`${prefix || 'JSON'} must be an object`);
  const out = clone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(base, key)) throw Error(`Unknown setting: ${prefix}${key}`);
    if (typeof base[key] === 'object' && base[key] !== null) out[key] = merge(base[key], value, `${prefix}${key}.`);
    else if (typeof value !== typeof base[key] || (typeof value === 'number' && !Number.isFinite(value))) throw Error(`Invalid type: ${prefix}${key}`);
    else out[key] = value;
  }
  return out;
}
function validateConfig(c) {
  const v=c.video,l=c.layout,g=c.gradient;
  if(!Number.isInteger(v.width)||!Number.isInteger(v.height)||v.width<144||v.height<144||v.width>3840||v.height>3840||v.width%2||v.height%2)throw Error('Video dimensions must be even integers between 144 and 3840.');
  if(!Number.isInteger(v.fps)||v.fps<1||v.fps>60||v.crf<0||v.crf>51||!Number.isInteger(v.threads)||v.threads<1||v.threads>32)throw Error('Invalid frame rate, quality, or CPU thread count.');
  if(!['cover','contain'].includes(v.fit)||!['ultrafast','superfast','veryfast','faster','fast','medium','slow','slower','veryslow'].includes(v.preset))throw Error('Invalid video fit or encoding speed.');
  if(['left','right','top','bottom'].some((k)=>l[k]<0||l[k]>=1)||l.left+l.right>=.95||l.top+l.bottom>=.95||l.gap<0||l.gap>200)throw Error('Invalid layout margins or text gap.');
  if(g.start<0||g.start>=g.end||g.end>1||g.opacity<0||g.opacity>1)throw Error('Gradient needs 0 ≤ start < end ≤ 1 and opacity 0–1.');
  const colors=[g.color,c.format.entity_color,...names.flatMap((name)=>{const s=c.styles[name];return [s.color,s.background,s.shadow];})].filter(Boolean);
  if(colors.some((color)=>!CSS.supports('color',color)))throw Error('One or more color values are invalid.');
  if(!c.headline.trim())throw Error('Headline cannot be empty.');
  for(const name of names){const s=c.styles[name];if(s.min_size<1||s.min_size>s.font_size||s.font_size>300||s.max_lines<1||s.max_lines>20)throw Error(`Invalid font size or maximum lines for ${name}.`);if(['padding_x','padding_y','radius'].some((k)=>s[k]<0||s[k]>200))throw Error(`Invalid padding or corner radius for ${name}.`);if(!s.color)throw Error(`${name} text color cannot be empty.`);if(c[name].length>4000)throw Error(`${name} exceeds 4000 characters.`);}
}
function pathValue(root, path) { return path.reduce((v, k) => v[k], root); }
const THEME_PATHS = [['gradient','color'],['format','entity_color'],['styles','category','color'],['styles','category','background'],['styles','category','shadow'],['styles','category','radius'],['styles','tag','color'],['styles','tag','background'],['styles','tag','shadow'],['styles','tag','radius'],['styles','headline','color'],['styles','description','color']];
function detectPreset() {
  for (const [key, preset] of Object.entries(PRESETS)) if (THEME_PATHS.every((path) => String(pathValue(config,path)).toLowerCase() === String(pathValue(preset.patch,path)).toLowerCase())) return key;
  return 'custom';
}
function markCustom(path) { if (['gradient','styles','format'].includes(path[0]) && activePreset !== 'custom') { activePreset = 'custom'; const select = $('theme-preset'); if (select) select.value = 'custom'; } }
function queue() { clearTimeout(timer); const token = ++revision; valid = false; buttons(); timer = setTimeout(() => preview(token), 120); }

function parseRuns(source, format, baseBold = false) {
  const result = [];
  let i = 0, text = '';
  const add = (value, style = {}) => { if (value) result.push({ text: value, bold: !!(baseBold || style.bold), italic: !!style.italic, code: !!style.code, color: style.color || null }); };
  while (i < source.length) {
    if (source[i] === '\\' && i + 1 < source.length) { text += source[i + 1]; i += 2; continue; }
    if (format.entities && source.startsWith('【entity-', i)) {
      const end = source.indexOf('】', i + 8);
      if (end >= 0) {
        add(text); text = '';
        const body = source.slice(i + 8, end), [id, ...attrs] = body.split('¦');
        const map = Object.fromEntries(attrs.map((part) => part.split('=').map((v) => v.trim())));
        add(map.canonical_name || map.label || map.display || map.name || map.text || map.title || id.replace(/[_-]+/g,' '), { bold: format.entity_bold, color: format.entity_color });
        i = end + 1; continue;
      }
    }
    if (format.markup && (source.startsWith('**', i) || source[i] === '*' || source[i] === '`')) {
      const marker = source.startsWith('**', i) ? '**' : source[i];
      const end = source.indexOf(marker, i + marker.length);
      if (end >= 0) { add(text); text = ''; add(source.slice(i + marker.length, end), marker === '**' ? {bold:true} : marker === '*' ? {italic:true} : {code:true}); i = end + marker.length; continue; }
    }
    if (format.markup && source[i] === '[') {
      const match = source.slice(i).match(/^\[([^\]\n]+)\]\([^)\s]+\)/);
      if (match) { add(text); text = ''; addRunsText(match[1]); i += match[0].length; continue; }
    }
    text += source[i++];
  }
  add(text);
  return result;
  function addRunsText(value) { add(value); }
}
function cssFont(style, run, px) {
  const family = run.code ? 'ui-monospace, monospace' : (style.font && !style.font.includes('/') ? style.font : 'Arial, system-ui, sans-serif');
  return `${run.italic ? 'italic ' : ''}${(style.bold || run.bold) ? '700 ' : '400 '}${px}px ${family}`;
}
function wrapRuns(ctx, runs, style, size, width, maxLines, scale) {
  const lineHeight = Math.max(1, Math.ceil(size * 1.18));
  const output = [];
  const words = [];
  for (const run of runs) {
    const parts = run.text.split(/(\s+)/).filter(Boolean);
    for (const part of parts) words.push({...run, text:part});
  }
  let line = [], lineWidth = 0;
  const measure = (item) => { ctx.font = cssFont(style, item, size); return ctx.measureText(item.text).width; };
  const push = () => { output.push({runs:line,width:lineWidth}); line=[]; lineWidth=0; };
  for (const word of words) {
    const w = measure(word);
    if (line.length && lineWidth + w > width && !/^\s+$/.test(word.text)) push();
    if (w > width && !/^\s+$/.test(word.text)) {
      const segments = [...word.text];
      for (const ch of segments) {
        const piece={...word,text:ch}, cw=measure(piece);
        if (line.length && lineWidth + cw > width) push();
        line.push(piece); lineWidth += cw;
      }
    } else { line.push(word); lineWidth += w; }
  }
  if (line.length || !output.length) push();
  const clipped = output.slice(0, maxLines);
  if (output.length > maxLines && clipped.length) {
    let last=clipped[clipped.length-1];
    while (last.runs.length && last.width > width - size) { const item=last.runs.pop(); ctx.font=cssFont(style,item,size); last.width-=ctx.measureText(item.text).width; }
    const ellipsis={...((last.runs.at(-1))||{bold:false,italic:false,code:false,color:null}),text:'…'};
    ctx.font=cssFont(style,ellipsis,size); last.runs.push(ellipsis); last.width+=ctx.measureText('…').width;
  }
  return {lines:clipped,lineHeight,width:Math.max(0,...clipped.map((line)=>line.width)),scale};
}
function drawOverlay(ctx, c, width, height) {
  const key=`${width}x${height}:${JSON.stringify(c)}`;
  if(key!==cachedOverlayKey){cachedOverlayCanvas=document.createElement('canvas');cachedOverlayCanvas.width=width;cachedOverlayCanvas.height=height;paintOverlay(cachedOverlayCanvas.getContext('2d'),c,width,height);cachedOverlayKey=key;}
  ctx.drawImage(cachedOverlayCanvas,0,0);
}
function paintOverlay(ctx, c, width, height) {
  const scale = Math.min(width/1080,height/1920);
  const gradient = c.gradient;
  const color = gradient.color || '#000000';
  const strip = ctx.createImageData(1,height);
  const parser=document.createElement('canvas').getContext('2d',{willReadFrequently:true});parser.fillStyle=color;parser.fillRect(0,0,1,1);const rgba=parser.getImageData(0,0,1,1).data;
  const cr=rgba[0],cg=rgba[1],cb=rgba[2];
  for(let y=0;y<height;y++) {
    let t=Math.max(0,Math.min(1,(y/(height-1||1)-gradient.start)/(gradient.end-gradient.start||1)));
    t=t*t*(3-2*t); const a=Math.round(255*gradient.opacity*t), i=y*4;
    strip.data[i]=cr; strip.data[i+1]=cg; strip.data[i+2]=cb; strip.data[i+3]=a;
  }
  const stripe=document.createElement('canvas'); stripe.width=1; stripe.height=height; stripe.getContext('2d').putImageData(strip,0,0); ctx.drawImage(stripe,0,0,width,height);
  const left=Math.round(width*c.layout.left), top=Math.round(height*c.layout.top);
  const available=width-Math.round(width*c.layout.right)-left;
  const maxHeight=height-Math.round(height*c.layout.bottom)-top;
  const blocks=[];
  for(const name of names) {
    const text=String(c[name]||'').trim(), style=c.styles[name]; if(!text) continue;
    const linesText=text.replace(/\r\n?/g,'\n').split('\n');
    const runLines=linesText.map((line)=>parseRuns(line,c.format,style.bold));
    let found=null;
    for(let factor=1;factor>=.599;factor-=.05) {
      const size=Math.max(style.min_size*scale,style.font_size*scale*factor);
      const wrapped=runLines.flatMap((runs)=>wrapRuns(ctx,runs,style,size,available-2*style.padding_x*scale,100,scale).lines);
      const lineResults=wrapped.slice(0,style.max_lines);
      const lineHeight=Math.max(1,Math.ceil(size*1.18));
      const boxWidth=Math.min(available,Math.max(0,...lineResults.map((line)=>line.width))+2*style.padding_x*scale);
      const boxHeight=lineResults.length*lineHeight+2*style.padding_y*scale;
      const shadow=style.shadow?Math.max(1,Math.round(scale*2)):0;
      found={style,lineResults,lineHeight,boxWidth,boxHeight,shadow,size};
      if(boxHeight+shadow<=maxHeight) break;
    }
    blocks.push({name,...found});
  }
  const gap=c.layout.gap*scale;
  const total=blocks.reduce((sum,b)=>sum+b.boxHeight+b.shadow,0)+gap*Math.max(0,blocks.length-1);
  if(total>maxHeight) throw Error('Text does not fit in the safe area. Shorten it or adjust the layout/font sizes.');
  let y=top;
  for(const block of blocks) {
    const s=block.style, px=s.padding_x*scale, py=s.padding_y*scale;
    const radius=s.radius*scale;
    if(s.shadow) { ctx.fillStyle=s.shadow; roundedRect(ctx,left+block.shadow,y+block.shadow,block.boxWidth,block.boxHeight,radius); ctx.fill(); }
    if(s.background) { ctx.fillStyle=s.background; roundedRect(ctx,left,y,block.boxWidth,block.boxHeight,radius); ctx.fill(); }
    let textY=y+py;
    for(const line of block.lineResults) {
      let x=left+px;
      for(const run of line.runs) {
        ctx.font=cssFont(s,run,block.size); ctx.textBaseline='middle'; ctx.fillStyle=run.color||s.color;
        const metrics=ctx.measureText(run.text); ctx.fillText(run.text,x,textY+block.lineHeight/2);
        if(run.code) { ctx.fillStyle='rgba(255,255,255,.12)'; }
        x+=metrics.width;
      }
      textY+=block.lineHeight;
    }
    y+=block.boxHeight+block.shadow+gap;
  }
}
function roundedRect(ctx,x,y,w,h,r) { ctx.beginPath(); ctx.roundRect(x,y,w,h,Math.min(r,w/2,h/2)); }
function makeOverlayCanvas(c, w, h) {
  const canvas=document.createElement('canvas'); canvas.width=w; canvas.height=h;
  drawOverlay(canvas.getContext('2d'),c,w,h); return canvas;
}
function preview(token) {
  try {
    validateConfig(config);
    const scale=Math.min(1,540/config.video.width,960/config.video.height);
    const canvas=makeOverlayCanvas(config,Math.max(1,Math.round(config.video.width*scale)),Math.max(1,Math.round(config.video.height*scale)));
    canvas.toBlob((blob)=>{
      if(token!==revision||!blob)return;
      if(overlayURL)URL.revokeObjectURL(overlayURL);
      overlayURL=URL.createObjectURL(blob); $('overlay').src=overlayURL;
      $('frame').style.aspectRatio=`${config.video.width}/${config.video.height}`;
      $('video').style.objectFit=config.video.fit; $('video').muted=config.video.mute;
      $('resolution-label').textContent=`${config.video.width} × ${config.video.height} · ${config.video.fps} fps`;
      $('preview-error').hidden=true; valid=true; buttons(); if(!busy)status('Preview ready · rendered on this device.');
    },'image/png');
  } catch(e) { valid=false; buttons(); $('preview-error').textContent=e.message; $('preview-error').hidden=false; status(e.message,true); }
}
function change(path,value) { let obj=config; for(const key of path.slice(0,-1))obj=obj[key]; obj[path.at(-1)]=value; markCustom(path); sync(); queue(); }
function field(parent,path,title,opt={}) {
  const value=pathValue(config,path), label=document.createElement('label'), caption=document.createElement('span');
  label.className='field'; caption.textContent=title; label.append(caption);
  const input=document.createElement(opt.choices?'select':opt.multiline?'textarea':'input');
  input.setAttribute('aria-label',title); input.name=path.join('.'); input.autocomplete='off';
  if(opt.choices) { for(const [v,t] of opt.choices){const o=document.createElement('option');o.value=v;o.textContent=t;input.append(o);} input.value=String(value); }
  else if(opt.multiline){input.value=value;input.rows=3;input.maxLength=4000;}
  else if(typeof value==='boolean'){input.type='checkbox';input.checked=value;}
  else if(typeof value==='number'){input.type='number';input.value=value;input.min=opt.min??0;input.max=opt.max??3840;input.step=opt.step??1;}
  else {input.type='text';input.value=value;input.maxLength=4000;}
  if(opt.color) {
    label.classList.add('color'); const wrap=document.createElement('div'), picker=document.createElement('input');
    picker.type='color';picker.value=/^#[0-9a-f]{6}$/i.test(value)?value:'#000000';picker.setAttribute('aria-label',`${title} picker`);
    picker.oninput=()=>{input.value=picker.value;change(path,picker.value);};input.addEventListener('input',()=>{if(/^#[0-9a-f]{6}$/i.test(input.value))picker.value=input.value;});wrap.append(picker,input);label.append(wrap);
  } else label.append(input);
  if(path.at(-1)==='font'){
    const load=document.createElement('button'),fontFile=document.createElement('input');
    load.type='button';load.className='secondary';load.textContent='Load local font';load.setAttribute('aria-label',`Load local font for ${title}`);
    fontFile.type='file';fontFile.accept='.ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2';fontFile.hidden=true;
    load.onclick=(event)=>{event.preventDefault();fontFile.click();};
    fontFile.onchange=async()=>{const selected=fontFile.files?.[0];fontFile.value='';if(!selected)return;try{const family=selected.name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' ').trim()||'Custom Font';const face=new FontFace(family,await selected.arrayBuffer());await face.load();document.fonts.add(face);input.value=family;change(path,family);status(`Font loaded: ${family}`);}catch(error){status(`Could not load font: ${error.message}`,true);}};
    label.append(load,fontFile);
  }
  input.addEventListener('input',()=>{
    if(typeof value==='number'&&(input.value===''||!input.validity.valid)){valid=false;buttons();status(`Enter a valid ${title.toLowerCase()}.`,true);return;}
    change(path,typeof value==='boolean'?input.checked:typeof value==='number'?Number(input.value):input.value);
  }); parent.append(label);
}
function buildFields() {
  const themes=$('theme-fields');themes.replaceChildren();
  const tl=document.createElement('label'), ts=document.createElement('span'), select=document.createElement('select');
  tl.className='field';tl.style.gridColumn='1 / -1';ts.textContent='Theme preset';select.id='theme-preset';
  for(const [key,preset] of Object.entries(PRESETS)){const o=document.createElement('option');o.value=key;o.textContent=preset.label;select.append(o);}
  const custom=document.createElement('option');custom.value='custom';custom.textContent='Custom';select.append(custom);select.value=activePreset;
  select.onchange=()=>{if(select.value==='custom'){activePreset='custom';return;}config=merge(config,PRESETS[select.value].patch);activePreset=select.value;buildFields();sync();queue();};tl.append(ts,select);themes.append(tl);
  const content=$('content-fields');content.replaceChildren();for(const name of names)field(content,[name],name[0].toUpperCase()+name.slice(1),{multiline:['headline','description'].includes(name)});
  const video=$('video-fields');video.replaceChildren();
  const resolution=document.createElement('label'), rtitle=document.createElement('span'), rselect=document.createElement('select');resolution.className='field';resolution.style.gridColumn='1 / -1';rtitle.textContent='Resolution';
  for(const [v,t] of [['1080','1080p · Full HD'],['720','720p · Lightweight'],['custom','Custom']]){const o=document.createElement('option');o.value=v;o.textContent=t;rselect.append(o);}
  rselect.value=config.video.width===1080&&config.video.height===1920?'1080':config.video.width===720&&config.video.height===1280?'720':'custom';
  rselect.onchange=()=>{if(rselect.value==='custom')return;config.video.width=Number(rselect.value);config.video.height=rselect.value==='720'?1280:1920;buildFields();sync();queue();};resolution.append(rtitle,rselect);video.append(resolution);
  for(const key of ['width','height'])field(video,['video',key],`${key} (px)`,{min:144,max:3840,step:2});
  field(video,['video','fps'],'Frame rate',{min:1,max:60});field(video,['video','fit'],'Video fit',{choices:[['cover','Cover · crop'],['contain','Contain · bars']]});
  field(video,['video','crf'],'Browser quality (approx.)',{min:12,max:35});field(video,['video','threads'],'CPU threads (FFmpeg only)',{min:1,max:32});
  field(video,['video','preset'],'Encoding speed (FFmpeg only)',{choices:['ultrafast','superfast','veryfast','faster','fast','medium','slow','slower','veryslow'].map(x=>[x,x])});field(video,['video','mute'],'Mute source audio');
  const mode=document.createElement('label'),mcap=document.createElement('span'),mselect=document.createElement('select');mode.className='field';mode.style.gridColumn='1 / -1';mcap.textContent='Export engine';
  for(const [v,t] of [['auto','Automatic · best available'],['mp4','MP4 · H.264'],['webm','WebM · VP9'],['ffmpeg','FFmpeg helper · exact settings']]){const o=document.createElement('option');o.value=v;o.textContent=t;o.disabled=v==='ffmpeg'&&!helper;mselect.append(o);}
  mselect.value=currentMode;mselect.onchange=()=>{currentMode=mselect.value;updateExportLabel();};mode.append(mcap,mselect);video.append(mode);updateExportLabel();
  const g=$('gradient-fields');g.replaceChildren();for(const k of ['start','end','opacity'])field(g,['gradient',k],`Fade ${k} (0–1)`,{min:0,max:1,step:.01});field(g,['gradient','color'],'Gradient color',{color:true});
  const layout=$('layout-fields');layout.replaceChildren();for(const k of ['left','right','top','bottom'])field(layout,['layout',k],`${k} margin (0–1)`,{min:0,max:.99,step:.005});field(layout,['layout','gap'],'Text gap (px)',{max:200});
  const styles=$('style-fields');styles.replaceChildren();
  const accent=document.createElement('label');accent.className='field color';const at=document.createElement('span'),ap=document.createElement('input');at.textContent='Quick accent color';ap.type='color';ap.value=config.styles.tag.background;
  ap.oninput=()=>{config.styles.tag.background=ap.value;config.styles.category.shadow=ap.value;activePreset='custom';buildFields();sync();queue();};accent.append(at,ap);styles.append(accent);
  for(const name of names){const details=document.createElement('details'),summary=document.createElement('summary'),group=document.createElement('div');summary.textContent=name[0].toUpperCase()+name.slice(1);group.className='fields';details.append(summary,group);
    for(const [key,label,opt] of [['font_size','Font size',{min:1,max:300}],['min_size','Minimum size',{min:1,max:300}],['max_lines','Maximum lines',{min:1,max:20}],['bold','Bold'],['color','Text color',{color:true}],['background','Background',{color:true}],['shadow','Shadow',{color:true}],['padding_x','Horizontal padding',{max:200}],['padding_y','Vertical padding',{max:200}],['radius','Corner radius',{max:200}],['font','Font family']])field(group,['styles',name,key],label,opt||{});
    styles.append(details);
  }
  const format=$('format-fields');format.replaceChildren();field(format,['format','markup'],'Inline formatting');field(format,['format','entities'],'Entity tags');field(format,['format','entity_color'],'Entity accent',{color:true});field(format,['format','entity_bold'],'Bold entities');
}
function setSource(next,extra={}) {
  if(!next||!next.size||next.size>500*1048576){status('Choose a nonempty video up to 500 MiB.',true);return false;}
  file=next;if(videoURL)URL.revokeObjectURL(videoURL);videoURL=URL.createObjectURL(file);const v=$('video');v.pause();v.src=videoURL;v.hidden=false;$('empty-bg').hidden=true;
  $('file-title').textContent=file.name;$('file-meta').textContent=`${(file.size/1048576).toFixed(1)} MiB · ${extra.creator||'Local device'} · click to replace`; $('source-note').textContent=extra.saved?`Saved to ${extra.saved}`:'';buttons();status('Video selected.');return true;
}
function selectFile(next){if(next)setSource(next);}
async function detectHelper(){
  if(location.protocol!=='http:'||!['localhost','127.0.0.1'].includes(location.hostname))return false;
  try{const r=await fetch('/api/defaults',{cache:'no-store'});return r.ok;}catch{return false;}
}
async function err(response){try{return (await response.json()).error||`HTTP ${response.status}`;}catch{return `HTTP ${response.status}`;}}
async function downloadReel(){
  if(!helper){status('Instagram fetching needs the existing local Python helper. Start it and open its local Reel Studio page.',true);return;}
  const url=$('reel-url').value.trim();if(!/instagram\.com\/(?:reel|reels)\//i.test(url)){status('Paste a public Instagram Reel link.',true);return;}
  $('fetch-reel').disabled=true;setBusy(true);setProgress(null,'Downloading Reel…');
  try{const r=await fetch('/api/download',{method:'POST',headers,body:JSON.stringify({url})});if(!r.ok)throw Error(await err(r));const blob=await r.blob();const hdr=(n)=>{try{return decodeURIComponent(r.headers.get(n)||'');}catch{return r.headers.get(n)||'';}};const name=hdr('X-Reel-Filename')||'reel.mp4';setSource(new File([blob],name,{type:blob.type||'video/mp4'}),{creator:hdr('X-Reel-Creator'),saved:hdr('X-Reel-Saved-Path')});if(hdr('X-Reel-Warning'))status(hdr('X-Reel-Warning'),true);
  }catch(e){status(e.message,true);}finally{$('fetch-reel').disabled=false;setBusy(false);}
}
function toBlob(canvas,type='image/png'){return new Promise((resolve,reject)=>canvas.toBlob((b)=>b?resolve(b):reject(Error('Could not encode image.')),type));}
async function save(blob,name){if(resultURL)URL.revokeObjectURL(resultURL);resultURL=URL.createObjectURL(blob);const a=$('download');a.href=resultURL;a.download=name;a.hidden=false;a.click();}
async function exportOverlay(){if(!valid||busy)return;setBusy(true);try{const canvas=makeOverlayCanvas(config,config.video.width,config.video.height);await save(await toBlob(canvas),'overlay.png');status('Transparent PNG exported on this device.');}catch(e){status(e.message,true);}finally{setBusy(false);}}
function qualityBitrate(){const crf=config.video.crf;return Math.round(Math.max(1.2,Math.min(24,10*Math.pow(2,(20-crf)/6)))*1e6);}
async function supportedCodec(format){
  const codecNames=format==='mp4'?['avc']:['vp9','vp8'];
  return getFirstEncodableVideoCodec(codecNames,{width:config.video.width,height:config.video.height,frameRate:config.video.fps,quality:new Quality({bitrate:qualityBitrate()})});
}
async function helperExport(){
  const bytes=new TextEncoder().encode(pretty(config)),prefix=new ArrayBuffer(4);new DataView(prefix).setUint32(0,bytes.length,false);
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest();activeXHR=xhr;xhr.open('POST','/api/export');xhr.setRequestHeader('X-Reel-Studio','1');xhr.setRequestHeader('Content-Type','application/octet-stream');xhr.responseType='blob';xhr.timeout=1800000;
    xhr.upload.onprogress=(e)=>{if(e.lengthComputable)setProgress(100*e.loaded/e.total,`Uploading · ${Math.round(100*e.loaded/e.total)}%`);};
    xhr.upload.onload=()=>{setProgress(null,'Rendering with FFmpeg…');progressPoll=setInterval(async()=>{try{const r=await fetch('/api/export-progress',{cache:'no-store'});if(!r.ok)return;const state=await r.json();if(state.active)setProgress(state.percent,state.message);}catch{}},350);};
    xhr.onprogress=(e)=>{if(e.loaded)setProgress(e.lengthComputable?100*e.loaded/e.total:null,e.lengthComputable?`Saving · ${Math.round(100*e.loaded/e.total)}%`:'Saving MP4…');};
    xhr.onload=()=>{activeXHR=null;if(xhr.status===200)resolve(xhr.response);else xhr.response.text().then((raw)=>{try{reject(Error(JSON.parse(raw).error||`HTTP ${xhr.status}`));}catch{reject(Error(`HTTP ${xhr.status}`));}});};
    xhr.onerror=()=>{activeXHR=null;reject(Error('Local helper disconnected during export.'));};xhr.ontimeout=()=>{activeXHR=null;reject(Error('Export timed out.'));};xhr.onabort=()=>{activeXHR=null;reject(Error('Export cancelled.'));};xhr.send(new Blob([prefix,bytes,file]));
  });
}
async function browserExport(kind){
  const format=kind==='webm'?new WebMOutputFormat():new Mp4OutputFormat();
  const codec=await supportedCodec(kind);if(!codec)throw Error(kind==='mp4'?'This device cannot encode MP4/H.264 at the selected size. Choose Automatic, WebM, or the FFmpeg helper.':'This device cannot encode WebM at the selected size. Choose Automatic or the FFmpeg helper.');
  let target=new BufferTarget(), saveDirectly=false;
  if(typeof window.showSaveFilePicker==='function'){
    try{const extension=kind==='webm'?'.webm':'.mp4',mime=kind==='webm'?'video/webm':'video/mp4';const handle=await window.showSaveFilePicker({suggestedName:`reel${extension}`,types:[{description:`${kind.toUpperCase()} video`,accept:{[mime]:[extension]}}]});target=new StreamTarget(await handle.createWritable(),{chunked:true});saveDirectly=true;}
    catch(error){if(error.name==='AbortError')throw Error('Export cancelled.');if(file.size>100*1048576)throw Error('This browser could not save a large export directly to disk. Use the FFmpeg helper or a smaller source video.');}
  }
  else if(file.size>100*1048576)throw Error('This browser cannot save a large export directly to disk. Use the FFmpeg helper or a smaller source video.');
  const input=new Input({formats:ALL_FORMATS,source:new BlobSource(file)}), output=new Output({format,target});
  const width=config.video.width,height=config.video.height,canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;const ctx=canvas.getContext('2d',{alpha:false});
  const conversion=await Conversion.init({input,output,tracks:'primary',video:{width,height,fit:config.video.fit,frameRate:config.video.fps,codec,quality:new Quality({bitrate:qualityBitrate()}),forceTranscode:true,hardwareAcceleration:'no-preference',processedWidth:width,processedHeight:height,process:(sample)=>{ctx.fillStyle='#000';ctx.fillRect(0,0,width,height);sample.draw(ctx,0,0,width,height);drawOverlay(ctx,config,width,height);return canvas;}},audio:{discard:config.video.mute}});
  if(!conversion.isValid)throw Error(`This browser cannot render one or more tracks: ${conversion.discardedTracks.map((x)=>x.reason).join(', ')}`);
  window.activeConversion=conversion;conversion.onProgress=(progress)=>setProgress(progress*100,`Rendering on this device · ${Math.round(progress*100)}%`);
  try{await conversion.execute();if(saveDirectly)return null;const data=output.target.buffer;if(!data)throw Error('The browser produced an empty video.');return new Blob([data],{type:format.mimeType});}finally{window.activeConversion=null;}
}
async function exportVideo(){
  if(!file||!valid||busy)return;cancelRequested=false;setBusy(true,true);$('download').hidden=true;
  try{
    let mode=currentMode;
    if(mode==='auto'){
      const candidates=[];
      if(await supportedCodec('mp4'))candidates.push('mp4');
      if(await supportedCodec('webm'))candidates.push('webm');
      let lastError;
      for(const candidate of candidates){
        try{const blob=await browserExport(candidate);if(blob)await save(blob,candidate==='webm'?'reel.webm':'reel.mp4');setProgress(100,'Done');status(blob?`${candidate.toUpperCase()} exported on this device.`:`${candidate.toUpperCase()} saved directly to disk.`);return;}
        catch(error){lastError=error;}
      }
      if(helper)mode='ffmpeg';
      else throw Error(lastError?`Browser export failed: ${lastError.message}`:'This device has no supported browser encoder. Start the local helper for FFmpeg export.');
    }
    let blob,name;
    usingHelperExport=mode==='ffmpeg';
    if(mode==='ffmpeg'){if(!helper)throw Error('FFmpeg export needs the local Python helper.');blob=await helperExport();name='reel.mp4';}
    else {blob=await browserExport(mode);name=mode==='webm'?'reel.webm':'reel.mp4';}
    if(blob)await save(blob,name);setProgress(100,'Done');status(blob?`${name.toUpperCase()} exported ${mode==='ffmpeg'?'with FFmpeg':'on this device'}.`:`${name.toUpperCase()} saved directly to disk.`);
  }catch(e){status(cancelRequested?'Export cancelled.':e.message,!cancelRequested);}finally{usingHelperExport=false;cancelRequested=false;setBusy(false);}
}
function cancelExport(){if(!busy)return;cancelRequested=true;if(window.activeConversion)window.activeConversion.cancel().catch(()=>{});if(activeXHR)activeXHR.abort();if(helper&&usingHelperExport)fetch('/api/cancel',{method:'POST',headers,body:'{}'}).catch(()=>{});status('Cancelling export…');}
function applyTemplate(){try{const next=merge(DEFAULT,JSON.parse($('json-editor').value));validateConfig(next);config=next;dirty=false;activePreset=detectPreset();buildFields();sync();queue();$('json-note').textContent='JSON applied. Checking layout…';}catch(e){$('json-note').textContent=e.message;status(e.message,true);}}
function applyContent(){try{const obj=JSON.parse($('content-json-editor').value);if(!obj||Array.isArray(obj)||typeof obj!=='object')throw Error('Content JSON must be an object.');const unknown=Object.keys(obj).filter((k)=>!names.includes(k));if(unknown.length)throw Error(`Unknown content key(s): ${unknown.join(', ')}`);config=merge(config,obj);contentDirty=false;activePreset=detectPreset();buildFields();sync();queue();$('content-json-note').textContent='Content JSON applied.';}catch(e){$('content-json-note').textContent=e.message;}}
function loadContent(){const out={};for(const n of names)out[n]=config[n];$('content-json-editor').value=pretty(out);contentDirty=false;$('content-json-note').textContent='';buttons();}
function init(){
  buildFields();sync();queue();
  detectHelper().then((available)=>{helper=available;$('fetch-reel').disabled=!helper;$('source-note').textContent=helper?'Instagram fetching and FFmpeg export are available through the local helper.':'Standalone mode · local video editing and browser export are available. Start the helper for Instagram fetching or FFmpeg export.';if(!helper){$('mode-manual').click();}else updateExportLabel();buildFields();});
  document.querySelectorAll('[data-tab]').forEach((b)=>b.onclick=()=>document.querySelectorAll('[data-tab]').forEach((n)=>{n.setAttribute('aria-selected',String(n===b));$(n.dataset.tab).hidden=n!==b;}));
  $('mode-fetch').onclick=()=>{$('fetch-inputs').hidden=false;$('manual-inputs').hidden=true;$('mode-fetch').setAttribute('aria-pressed','true');$('mode-manual').setAttribute('aria-pressed','false');};
  $('mode-manual').onclick=()=>{$('fetch-inputs').hidden=true;$('manual-inputs').hidden=false;$('mode-fetch').setAttribute('aria-pressed','false');$('mode-manual').setAttribute('aria-pressed','true');};
  $('fetch-reel').onclick=downloadReel;$('reel-url').onkeydown=(e)=>{if(e.key==='Enter')downloadReel();};
  $('video-file').onchange=(e)=>{selectFile(e.target.files[0]);e.target.value='';};
  const drop=$('drop');drop.onkeydown=(e)=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();$('video-file').click();}};
  for(const event of ['dragenter','dragover'])drop.addEventListener(event,(e)=>{e.preventDefault();drop.classList.add('drag');});
  for(const event of ['dragleave','drop'])drop.addEventListener(event,(e)=>{e.preventDefault();drop.classList.remove('drag');if(event==='drop')selectFile(e.dataTransfer.files[0]);});
  $('json-editor').oninput=()=>{dirty=true;buttons();$('json-note').textContent='Unapplied edits. Apply JSON before exporting.';};$('apply-json').onclick=applyTemplate;
  $('import-json').onclick=()=>$('json-file').click();$('json-file').onchange=async(e)=>{const f=e.target.files[0];e.target.value='';if(f){$('json-editor').value=await f.text();dirty=true;applyTemplate();}};
  $('save-json').onclick=()=>{if(!dirty)save(new Blob([pretty(config)],{type:'application/json'}),'content.json');};
  $('content-json-editor').oninput=()=>{contentDirty=true;buttons();};$('content-json-apply').onclick=applyContent;$('content-json-load').onclick=loadContent;
  $('content-json-import').onclick=()=>$('content-json-file').click();$('content-json-file').onchange=async(e)=>{const f=e.target.files[0];e.target.value='';if(f){$('content-json-editor').value=await f.text();applyContent();}};
  $('reset').onclick=()=>{if(!confirm('Reset settings? Selected video will stay.'))return;config=clone(DEFAULT);dirty=false;contentDirty=false;activePreset='classic';buildFields();sync();queue();};
  $('video').onloadedmetadata=transport;$('video').ontimeupdate=transport;$('video').onplay=transport;$('video').onpause=transport;$('video').onended=transport;
  $('video').onerror=()=>status('This browser cannot preview the selected codec. Try another video format.',true);
  $('play').onclick=()=>{$('video').paused?$('video').play().catch((e)=>status(e.message,true)):$('video').pause();};$('seek').oninput=()=>{const v=$('video');if(Number.isFinite(v.duration))v.currentTime=v.duration*Number($('seek').value)/1000;};
  $('export').onclick=exportVideo;$('export-cancel').onclick=cancelExport;$('overlay-export').onclick=exportOverlay;
  $('fullscreen').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.querySelector('.stage').requestFullscreen();}catch{status('Fullscreen is unavailable in this browser.',true);}};
  for(const handle of document.querySelectorAll('[data-resize]')){
    const key=handle.dataset.resize,property=key==='content'?'--content-width':'--style-width';let width=Number(handle.getAttribute('aria-valuenow')),start;
    const set=(v)=>{width=Math.max(240,Math.min(460,v));document.documentElement.style.setProperty(property,`${width}px`);handle.setAttribute('aria-valuenow',String(width));};
    try{const saved=Number(localStorage.getItem(`reel-panel-${key}`));if(saved>=240&&saved<=460)set(saved);}catch{}
    handle.onpointerdown=(e)=>{start={x:e.clientX,width};handle.setPointerCapture(e.pointerId);e.preventDefault();};
    handle.onpointermove=(e)=>{if(start)set(start.width+(e.clientX-start.x)*(key==='content'?1:-1));};
    handle.onpointerup=handle.onpointercancel=()=>{start=undefined;try{localStorage.setItem(`reel-panel-${key}`,String(width));}catch{}};
  }
  window.addEventListener('pagehide',()=>{clearTimeout(timer);for(const url of [videoURL,overlayURL,resultURL])if(url)URL.revokeObjectURL(url);});
}
function transport(){const v=$('video');$('play').disabled=!Number.isFinite(v.duration);$('seek').disabled=$('play').disabled;$('seek').value=v.duration?1000*v.currentTime/v.duration:0;$('time').textContent=`${fmt(v.currentTime)} / ${fmt(v.duration)}`;$('play').textContent=v.paused?'▶':'Ⅱ';}
function fmt(s){return Number.isFinite(s)?`${Math.floor(s/60)}:${String(Math.floor(s%60)).padStart(2,'0')}`:'0:00';}
init();
