/* Farm Doctor native layer: loaded AFTER the main script. Overrides TTS, recording, saving; adds Field Photos tab. */
(function(){
const CAP = window.Capacitor, isNative = !!(CAP && CAP.isNativePlatform && CAP.isNativePlatform());
const P = n => CAP && CAP.Plugins && CAP.Plugins[n];

/* ---------- IndexedDB (recordings + photos; no 5 MB localStorage limit) ---------- */
const DB = new Promise((res,rej)=>{const r=indexedDB.open('farmdoctor',1);r.onupgradeneeded=()=>r.result.createObjectStore('kv',{keyPath:'k'});r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
const tx=(m,f)=>DB.then(db=>new Promise((res,rej)=>{const t=db.transaction('kv',m);const rq=f(t.objectStore('kv'));t.oncomplete=()=>res(rq.result);t.onerror=()=>rej(t.error)}));
const idbPut=v=>tx('readwrite',s=>s.put(v)), idbDel=k=>tx('readwrite',s=>s.delete(k)), idbAll=()=>tx('readonly',s=>s.getAll());
let recCache={}, photos=[], draft={crop:'',problem:'',note:''};

const _load=window.load;
window.load=function(k,d){ return k===STORAGE.rec ? recCache : _load(k,d); };

/* ---------- SAVE / SHARE FILES (blob downloads do not work in Android WebView) ---------- */
async function shareText(name, txt){
  const fs=P('Filesystem'), sh=P('Share');
  const w=await fs.writeFile({path:name,data:txt,directory:'CACHE',encoding:'utf8'});
  await sh.share({title:name,url:w.uri,dialogTitle:name});
}
const _saveFile=window.saveFile;
window.saveFile=function(name,txt){ if(isNative) shareText(name,txt).catch(()=>{}); else _saveFile(name,txt); };

/* ---------- TEXT TO SPEECH ---------- */
let ttsToken=0, ttsLangs=null;
const CAND={en:['en-ZW','en-ZA','en-GB','en-US'],sn:['sn-ZW','sn','sw-KE','sw-TZ','en-ZA','en-GB'],nd:['nd-ZW','nr-ZA','zu-ZA','sw-KE','en-ZA','en-GB']};
async function pickLang(){
  if(!ttsLangs){ try{ ttsLangs=(await P('TextToSpeech').getSupportedLanguages()).languages.map(x=>String(x)); }catch(e){ttsLangs=[]} }
  const low=ttsLangs.map(x=>x.toLowerCase().replace('_','-'));
  for(const c of CAND[lang]||CAND.en){ const i=low.findIndex(x=>x===c.toLowerCase()||x.startsWith(c.toLowerCase()+'-')); if(i>=0) return ttsLangs[i]; }
  return 'en-US';
}
const _speak=window.speak, _stopSpeak=window.stopSpeak;
window.speak=async function(text,id){
  if(!isNative||!P('TextToSpeech')) return _speak(text,id);
  const tts=P('TextToSpeech'), my=++ttsToken;
  try{ await tts.stop(); }catch(e){}
  speakingId=id||null; render();
  try{
    await tts.speak({text:String(text).trim(),lang:await pickLang(),rate:0.9,pitch:1,volume:1,category:'playback'});
  }catch(e){ if(my===ttsToken) alert(T('tts_warn')); }
  if(my===ttsToken){ speakingId=null; render(); }
};
window.stopSpeak=function(){
  ttsToken++; speakingId=null;
  if(isNative&&P('TextToSpeech')) P('TextToSpeech').stop().catch(()=>{}); else _stopSpeak();
};

/* ---------- VOICE RECORDING ---------- */
let webRec=null, webStream=null, webChunks=[];
async function recBegin(){
  if(isNative&&P('VoiceRecorder')){
    const VR=P('VoiceRecorder'), p=await VR.requestAudioRecordingPermission();
    if(!(p&&p.value)) throw new Error('perm');
    await VR.startRecording(); return;
  }
  webStream=await navigator.mediaDevices.getUserMedia({audio:true}); webChunks=[];
  const mime=['audio/webm;codecs=opus','audio/webm','audio/mp4','audio/ogg'].find(m=>MediaRecorder.isTypeSupported(m));
  webRec=new MediaRecorder(webStream,mime?{mimeType:mime}:undefined);
  webRec.ondataavailable=e=>{if(e.data.size)webChunks.push(e.data)};
  webRec.start();
}
function recEnd(){
  if(isNative&&P('VoiceRecorder')) return P('VoiceRecorder').stopRecording().then(r=>`data:${r.value.mimeType||'audio/aac'};base64,${r.value.recordDataBase64}`);
  return new Promise((res,rej)=>{
    webRec.onstop=()=>{webStream.getTracks().forEach(t=>t.stop());const rd=new FileReader();rd.onload=()=>res(rd.result);rd.onerror=rej;rd.readAsDataURL(new Blob(webChunks,{type:webRec.mimeType}))};
    webRec.stop();
  });
}
window.startRecording=async function(type,id){
  stopSpeak();
  try{ await recBegin(); recTargetKey=recKey(type,id); recorder={state:'recording'}; render(); }
  catch(e){ alert(T('rec_err')); }
};
window.stopRecording=async function(){
  if(!recorder||!recTargetKey) return;
  const key=recTargetKey;
  try{
    const data=await recEnd();
    recCache[key]=data; await idbPut({k:'rec:'+key,data});
    recorder=null; recTargetKey=null; render(); alert(T('rec_saved'));
  }catch(e){ recorder=null; recTargetKey=null; render(); alert(T('rec_err')); }
};
window.deleteRecording=function(type,id){ const k=recKey(type,id); delete recCache[k]; idbDel('rec:'+k); render(); };
window.playRecording=function(type,id){
  const d=recCache[recKey(type,id)]; if(!d) return; stopSpeak();
  if(currentAudio){currentAudio.pause();currentAudio=null}
  currentAudio=new Audio(d); currentAudio.play().catch(()=>alert(T('rec_err')));
};
window.resetAll=async function(){
  if(!confirm('Reset custom language data and voice notes? (Field photos are kept.)')) return;
  for(const k of Object.keys(recCache)) await idbDel('rec:'+k);
  [STORAGE.pack,STORAGE.ver,STORAGE.update].forEach(k=>{try{localStorage.removeItem(k)}catch(e){}});
  location.reload();
};

/* ---------- FIELD PHOTOS ---------- */
const PT={
 en:{tab:'Photos',title:'Field Photos for Research',take:'📷 Take Photo',crop:'Crop',prob:'Problem seen',unsure:'Not sure',note:'Notes (what you see, when it started)',share:'📤 Share',del:'🗑 Delete',exp:'📤 Export all (CSV)',empty:'No photos yet.',del_q:'Delete this photo?'},
 sn:{tab:'Mifananidzo',title:'Mifananidzo Yemunda Yekutsvaga',take:'📷 Tora Mufananidzo',crop:'Chirimwa',prob:'Dambudziko rawonekwa',unsure:'Handina chokwadi',note:'Zvinyorwa (zvaunoona, rakatanga rini)',share:'📤 Tumira',del:'🗑 Bvisa',exp:'📤 Tumira zvose (CSV)',empty:'Hapana mifananidzo.',del_q:'Bvisa mufananidzo uyu?'},
 nd:{tab:'Izithombe',title:'Izithombe Zensimu Zocwaningo',take:'📷 Thatha Isithombe',crop:'Isitshalo',prob:'Inkinga ebonwayo',unsure:'Angiqinisekanga',note:'Amanothi (okubonayo, kuqale nini)',share:'📤 Thumela',del:'🗑 Susa',exp:'📤 Thumela konke (CSV)',empty:'Akukho zithombe.',del_q:'Susa lesi sithombe?'}
};
const PX=k=>(PT[lang]||PT.en)[k]||PT.en[k];

const css=document.createElement('style');
css.textContent='.tabs{grid-template-columns:repeat(5,1fr)!important}.tab-btn{font-size:10px!important;padding:2px!important}.ph{width:100%;border-radius:12px;margin-top:8px;max-height:320px;object-fit:cover}.fld{width:100%;padding:12px;border-radius:12px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font-size:14px;margin-top:8px}';
document.head.appendChild(css);
const nav=document.querySelector('.tabs'), pb=document.createElement('button');
pb.className='tab-btn'; pb.dataset.tab='photos';
pb.onclick=()=>{activeTab='photos'; stopSpeak(); render();};
nav.appendChild(pb);

function renderPhotos(){
  const opt=(arr,sel)=>arr.map(([v,l])=>`<option value="${esc(v)}" ${sel===v?'selected':''}>${esc(l)}</option>`).join('');
  const crops=[['',PX('crop')+'…'],...CROPS.map(c=>[c.id,c.icon+' '+(c.names[lang]||c.names.en)])];
  const probs=[['',PX('unsure')],...PROBLEMS.map(p=>[p.id,p.names[lang]||p.names.en])];
  let h=`<div class="card"><h2 style="margin-top:0">${esc(PX('title'))}</h2>
   <select class="fld" onchange="window.__fd.d('crop',this.value)">${opt(crops,draft.crop)}</select>
   <select class="fld" onchange="window.__fd.d('problem',this.value)">${opt(probs,draft.problem)}</select>
   <textarea class="fld" rows="2" placeholder="${esc(PX('note'))}" oninput="window.__fd.d('note',this.value)">${esc(draft.note)}</textarea>
   <button class="btn-primary" onclick="window.__fd.take()">${esc(PX('take'))}</button>`;
  if(photos.length) h+=`<button class="btn-alt" onclick="window.__fd.exp()">${esc(PX('exp'))}</button>`;
  h+=`</div>`;
  if(!photos.length) h+=`<p class="muted">${esc(PX('empty'))}</p>`;
  photos.forEach(p=>{
    const pr=PROBLEMS.find(x=>x.id===p.problem), cr=CROPS.find(x=>x.id===p.crop);
    h+=`<div class="card"><div class="muted">${esc(new Date(p.ts).toLocaleString())}${p.lat!=null?` · 📍 ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`:''}</div>
     <h3 style="margin-top:4px">${cr?cr.icon+' '+esc(cr.names[lang]||cr.names.en):''} ${pr?'· '+esc(pr.names[lang]||pr.names.en):''}</h3>
     <img class="ph" src="${p.data}">${p.note?`<p style="font-size:13.5px">${esc(p.note)}</p>`:''}
     <div class="rec-item"><button onclick="window.__fd.share('${p.k}')">${esc(PX('share'))}</button><button class="rec-del" onclick="window.__fd.del('${p.k}')">${esc(PX('del'))}</button></div></div>`;
  });
  return h;
}
const shrink=src=>new Promise((res,rej)=>{const i=new Image();i.onload=()=>{const s=Math.min(1,1280/Math.max(i.width,i.height)),c=document.createElement('canvas');c.width=i.width*s;c.height=i.height*s;c.getContext('2d').drawImage(i,0,0,c.width,c.height);res(c.toDataURL('image/jpeg',0.8))};i.onerror=rej;i.src=src});
const pickFile=()=>new Promise((res,rej)=>{const f=document.createElement('input');f.type='file';f.accept='image/*';f.capture='environment';f.onchange=()=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=rej;f.files[0]?r.readAsDataURL(f.files[0]):rej()};f.click()});
const getLoc=()=>new Promise(res=>{if(!navigator.geolocation)return res(null);navigator.geolocation.getCurrentPosition(p=>res(p.coords),()=>res(null),{timeout:6000,maximumAge:60000})});
const meta=p=>`Farm Doctor photo ${new Date(p.ts).toISOString()} crop=${p.crop||'?'} problem=${p.problem||'?'} gps=${p.lat!=null?p.lat+','+p.lon:'n/a'} note=${p.note||''}`;

window.__fd={
  d:(k,v)=>{draft[k]=v},
  async take(){
    let src;
    try{
      src=(isNative&&P('Camera'))
        ? (await P('Camera').getPhoto({quality:80,width:1600,resultType:'dataUrl',source:'CAMERA',correctOrientation:true,saveToGallery:false})).dataUrl
        : await pickFile();
    }catch(e){return}
    if(!src) return;
    const data=await shrink(src), c=await getLoc();
    const rec={k:'photo:'+Date.now(),data,ts:Date.now(),crop:draft.crop,problem:draft.problem,note:draft.note,lat:c?c.latitude:null,lon:c?c.longitude:null};
    await idbPut(rec); photos.unshift(rec); draft.note=''; render();
  },
  async share(k){
    const p=photos.find(x=>x.k===k); if(!p) return; const name='farmdoctor_'+p.ts+'.jpg';
    try{
      if(isNative){ const w=await P('Filesystem').writeFile({path:name,data:p.data.split(',')[1],directory:'CACHE'}); await P('Share').share({title:'Farm Doctor photo',text:meta(p),url:w.uri}); }
      else if(navigator.share){ const b=await (await fetch(p.data)).blob(); await navigator.share({files:[new File([b],name,{type:'image/jpeg'})],text:meta(p)}); }
      else { const a=document.createElement('a'); a.href=p.data; a.download=name; a.click(); }
    }catch(e){}
  },
  async del(k){ if(!confirm(PX('del_q'))) return; await idbDel(k); photos=photos.filter(x=>x.k!==k); render(); },
  exp(){
    const q=s=>'"'+String(s==null?'':s).replace(/"/g,'""')+'"';
    const rows=['file,timestamp,crop,problem,latitude,longitude,note',...photos.map(p=>[ 'farmdoctor_'+p.ts+'.jpg',new Date(p.ts).toISOString(),p.crop,p.problem,p.lat,p.lon,p.note].map(q).join(','))];
    saveFile('farmdoctor-photo-log.csv',rows.join('\n'));
  }
};

/* ---------- RENDER WRAPPER ---------- */
const _render=window.render;
window.render=function(){
  _render();
  pb.textContent='📷 '+PX('tab'); pb.classList.toggle('active',activeTab==='photos');
  if(activeTab==='photos') document.getElementById('content').innerHTML=renderPhotos();
};

/* ---------- BOOT: load media, migrate old localStorage voice notes ---------- */
(async function(){
  try{
    const old=JSON.parse(localStorage.getItem(STORAGE.rec)||'{}');
    for(const k in old) await idbPut({k:'rec:'+k,data:old[k]});
    localStorage.removeItem(STORAGE.rec);
  }catch(e){}
  try{
    (await idbAll()).forEach(r=>{ if(r.k.startsWith('rec:')) recCache[r.k.slice(4)]=r.data; else if(r.k.startsWith('photo:')) photos.push(r); });
    photos.sort((a,b)=>b.ts-a.ts);
  }catch(e){}
  render();
})();
})();
