(()=>{
'use strict';
const el=id=>document.getElementById(id), modal=el('skin'), view=el('skView'), status=el('skStatus'), history=el('skHistory');
const PROFILE_KEY='beauty-skin-profile-v1';
const GOALS=[
 ['lines','Мелкие морщины и первые признаки возрастных изменений'],
 ['hydration','Сухость, стянутость и обезвоженность по ощущениям'],
 ['tone','Неравномерный тон и пигментные пятна'],
 ['redness','Покраснение и реактивность'],
 ['eyes','Тёмные круги и область под глазами'],
 ['texture','Рельеф и визуальная текстура кожи']
];
const DEFAULT_PROFILE={skinType:'unknown',sensitivity:'unknown',goals:[]};
let rows=[],db,net,session=0,profile=readProfile(),faceBackend='unknown';
const date=r=>new Date(r.id).toLocaleString('ru-RU',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
function readProfile(){try{const p=JSON.parse(localStorage.getItem(PROFILE_KEY)||'{}');return {skinType:['unknown','normal','combination','dry','oily'].includes(p.skinType)?p.skinType:'unknown',sensitivity:['unknown','low','high'].includes(p.sensitivity)?p.sensitivity:'unknown',goals:Array.isArray(p.goals)?p.goals.filter(x=>GOALS.some(g=>g[0]===x)):[]};}catch{return {...DEFAULT_PROFILE};}}
function saveProfile(){
 profile={skinType:el('skSkinType').value,sensitivity:el('skSensitivity').value,goals:GOALS.filter(([key])=>el('goal-'+key)?.checked).map(([key])=>key)};
 try{localStorage.setItem(PROFILE_KEY,JSON.stringify(profile));el('skProfileStatus').textContent='Профиль сохранён только в этом браузере.';}
 catch{el('skProfileStatus').textContent='Не удалось сохранить профиль. Проверь настройки хранилища браузера.';}
}
async function database(op,arg){
 if(!db)db=await new Promise((ok,no)=>{const req=indexedDB.open('care-photo-diary',1);req.onupgradeneeded=()=>req.result.createObjectStore('photos',{keyPath:'id'});req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error);});
 return new Promise((ok,no)=>{const tx=db.transaction('photos',op==='getAll'?'readonly':'readwrite'),store=tx.objectStore('photos'),req=op==='getAll'?store.getAll():store[op](arg);let value;req.onsuccess=()=>value=req.result;tx.oncomplete=()=>ok(value);tx.onabort=()=>no(tx.error);tx.onerror=()=>no(tx.error);});
}
function loadAI(){
 if(!net)net=(async()=>{
  if(!window.faceapi)await new Promise((ok,no)=>{const s=document.createElement('script');s.src='./model/face-api.js';s.onload=ok;s.onerror=no;document.head.append(s)});
  const f=window.faceapi;
  try{const ready=await f.tf.setBackend('webgl');if(!ready)throw new Error('WebGL backend unavailable');}catch{await f.tf.setBackend('cpu');}
  await f.tf.ready();faceBackend=f.tf.getBackend?f.tf.getBackend():'unknown';
  await Promise.all([f.nets.tinyFaceDetector.loadFromUri('./model'),f.nets.faceLandmark68TinyNet.loadFromUri('./model')]);return f;
 })().catch(e=>{net=null;throw e});
 return net;
}
const ZONES={
 forehead:[160,105,160,42],
 underLeft:[125,197,72,27],underRight:[283,197,72,27],
 cheekLeft:[94,239,88,66],cheekRight:[298,239,88,66],
 nose:[205,238,70,58],chin:[185,350,110,38],
 crowFeetLeft:[94,132,52,76],crowFeetRight:[334,132,52,76],
 glabella:[204,178,72,42],
 nasolabialLeft:[124,238,48,70],nasolabialRight:[308,238,48,70]
};
function fail(msg){throw Object.assign(new Error(msg),{friendly:true});}
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
function srgb(v){v/=255;return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4);}
function rgbLab(r,g,b){
 const R=srgb(r),G=srgb(g),B=srgb(b);
 const x=(.4124564*R+.3575761*G+.1804375*B)/.95047;
 const y=(.2126729*R+.7151522*G+.072175*B);
 const z=(.0193339*R+.119192*G+.9503041*B)/1.08883;
 const f=v=>v>.008856?Math.cbrt(v):(7.787*v+16/116);
 const X=f(x),Y=f(y),Z=f(z);
 return [116*Y-16,500*(X-Y),200*(Y-Z)];
}
function regionStats(ctx,rect){
 const [rx,ry,rw,rh]=rect,x=clamp(Math.round(rx),0,479),y=clamp(Math.round(ry),0,479),w=clamp(Math.round(rw),1,480-x),h=clamp(Math.round(rh),1,480-y);
 const data=ctx.getImageData(x,y,w,h).data,n=w*h,lums=new Float32Array(n);let sumL=0,sumA=0,sumB=0,clip=0,edge=0,lap=0,k=0;
 for(let i=0;i<n;i++){
  const j=i*4,[L,a,b]=rgbLab(data[j],data[j+1],data[j+2]);lums[i]=L;sumL+=L;sumA+=a;sumB+=b;
  if(L>98||L<5)clip++;
 }
 const meanL=sumL/n,meanA=sumA/n,meanB=sumB/n;let varL=0,varA=0;
 for(let i=0;i<n;i++){const j=i*4,[L,a]=rgbLab(data[j],data[j+1],data[j+2]);varL+=(L-meanL)**2;varA+=(a-meanA)**2;}
 // Spread of local brightness averages across a 4x4 grid: a cautious proxy for visible tone variation.
 const tile=[];
 for(let gy=0;gy<4;gy++)for(let gx=0;gx<4;gx++){
  let s=0,c=0;const x0=Math.floor(gx*w/4),x1=Math.floor((gx+1)*w/4),y0=Math.floor(gy*h/4),y1=Math.floor((gy+1)*h/4);
  for(let yy=y0;yy<y1;yy++)for(let xx=x0;xx<x1;xx++){s+=lums[yy*w+xx];c++;}
  if(c)tile.push(s/c);
 }
 const tm=tile.reduce((a,v)=>a+v,0)/(tile.length||1),tileSD=Math.sqrt(tile.reduce((a,v)=>a+(v-tm)**2,0)/(tile.length||1));
 // Laplacian RMS describes image microcontrast, not pore size or wrinkle depth.
 if(w>2&&h>2)for(let yy=1;yy<h-1;yy++)for(let xx=1;xx<w-1;xx++){
  const i=yy*w+xx,g=lums[i],gx=lums[i+1]-lums[i-1],gy=lums[i+w]-lums[i-w],v=4*g-lums[i-1]-lums[i+1]-lums[i-w]-lums[i+w];
  edge+=Math.hypot(gx,gy);lap+=v*v;k++;
 }
 return {meanL,meanA,meanB,sdL:Math.sqrt(varL/n),sdA:Math.sqrt(varA/n),toneVariation:tileSD,edge:k?edge/k:0,microContrast:k?Math.sqrt(lap/k):0,clipped:clip/n};
}
function blend(a,b,key){return (a[key]+b[key])/2;}
async function scan(file){
 if(!file.type.startsWith('image/'))fail('Выбери изображение в формате JPEG, PNG или HEIC, который поддерживает браузер.');
 if(file.size>20*1024*1024)fail('Файл слишком большой. Выбери фото размером до 20 МБ.');
 const img=new Image(),url=URL.createObjectURL(file);
 try{img.src=url;await img.decode()}catch{fail('Не удалось открыть фото. Выбери JPEG или PNG.')}finally{URL.revokeObjectURL(url)}
 const src=document.createElement('canvas'),scale=Math.min(1,1440/Math.max(img.width,img.height));src.width=Math.max(1,Math.round(img.width*scale));src.height=Math.max(1,Math.round(img.height*scale));src.getContext('2d').drawImage(img,0,0,src.width,src.height);
 const f=await loadAI(),faces=await f.detectAllFaces(src,new f.TinyFaceDetectorOptions({inputSize:512,scoreThreshold:.45})).withFaceLandmarks(true);
 if(!faces.length)fail('Лицо не найдено. Посмотри прямо в камеру и подойди к окну.');
 if(faces.length>1)fail('В кадре несколько лиц. Выбери одиночный портрет.');
 const p=faces[0].landmarks.positions,center=(start)=>p.slice(start,start+6).reduce((a,v)=>[a[0]+v.x/6,a[1]+v.y/6],[0,0]);
 const [x,y]=center(36),[u,v]=center(42),d=Math.hypot(u-x,v-y),angle=Math.atan2(v-y,u-x);
 if(d<95)fail('Лицо слишком далеко. Сними портрет крупнее.');
 if(Math.abs(angle)>.3||Math.abs((p[30].x-(x+u)/2)*Math.cos(angle)+(p[30].y-(y+v)/2)*Math.sin(angle))>.22*d)fail('Для сравнения нужен снимок анфас. Держи голову прямо.');
 const canvas=document.createElement('canvas');canvas.width=canvas.height=480;const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.fillStyle='#201912';ctx.fillRect(0,0,480,480);
 ctx.translate(240,170);ctx.scale(170/d,170/d);ctx.rotate(-angle);ctx.translate(-(x+u)/2,-(y+v)/2);ctx.drawImage(src,0,0);
 const regions={};for(const [key,rect] of Object.entries(ZONES))regions[key]=regionStats(ctx,rect);
 const cheekL=regions.cheekLeft,cheekR=regions.cheekRight,cheeks={
  meanL:blend(cheekL,cheekR,'meanL'),meanA:blend(cheekL,cheekR,'meanA'),
  toneVariation:blend(cheekL,cheekR,'toneVariation'),microContrast:blend(cheekL,cheekR,'microContrast'),
  edge:blend(cheekL,cheekR,'edge'),sdL:blend(cheekL,cheekR,'sdL')
 };
 const under=blend(regions.underLeft,regions.underRight,'meanL');
 const global=regionStats(ctx,[90,90,300,330]);
 const skinFeatures=window.SkinVision?await window.SkinVision.analyse(ctx,ZONES):null;
 if(skinFeatures)skinFeatures.faceDetectorBackend=faceBackend;
 let wrinkleAI={ready:false,reason:'Специализированная модель ещё не импортирована. Для неё требуются два ONNX-файла: BiSeNet face parsing и FFHQ-Wrinkle Attention U-Net. Базовые локальные GPU-показатели работают независимо.'};
 if(window.SkinAI){
  const modelStatus=await window.SkinAI.getStatus();
  if(modelStatus.installed){
   try{wrinkleAI=await window.SkinAI.analyse(canvas,ZONES);}
   catch(error){wrinkleAI={ready:false,reason:error&&error.message?error.message:'Не удалось запустить экспериментальную модель.'};}
  }else if(modelStatus.parser||modelStatus.wrinkle){
   wrinkleAI.reason=`Импортирована только часть комплекта. BiSeNet: ${modelStatus.parser?'готова':'не установлена'}; U-Net: ${modelStatus.wrinkle?'готова':'не установлена'}. Для сегментации нужны обе модели.`;
  }
 }
 const warnings=[];
 if(global.meanL<34||global.meanL>88||global.clipped>.08)warnings.push('Экспозиция далека от подходящей: повтори снимок при мягком равномерном свете.');
 if(Math.abs(cheekL.meanL-cheekR.meanL)>9)warnings.push('Освещение щёк заметно различается слева и справа. Сравнение тона будет менее надёжным.');
 if(global.microContrast<2.1||d<140)warnings.push('Детали могут быть размыты. Сними лицо крупнее и проверь фокус.');
 if(Math.max(...Object.values(regions).map(q=>q.clipped))>.16)warnings.push('На отдельных участках есть пересвет или глубокая тень.');
 const metrics={
  toneVariation:cheeks.toneVariation,
  cheekColorA:cheeks.meanA,
  microContrast:cheeks.microContrast,
  underEyeDifference:cheeks.meanL-under,
  cheekAsymmetry:Math.abs(cheekL.meanL-cheekR.meanL),
  cheekColorAsymmetry:Math.abs(cheekL.meanA-cheekR.meanA),
  foreheadTone:regions.forehead.meanL,
  skinBrightness:cheeks.meanL,
  photoQuality:{brightness:global.meanL,sharpness:global.microContrast,clipped:global.clipped,faceScale:d/Math.min(src.width,src.height),sourceAspect:src.width/src.height},
 skinFeatures
 };
 return {id:Date.now(),photo:canvas.toDataURL('image/jpeg',.91),warnings,metrics,regions,wrinkleAI,analysisVersion:6,profileAtScan:JSON.parse(JSON.stringify(profile))};
}
function metricValue(r,key){
 if(r.metrics&&!Array.isArray(r.metrics)&&Number.isFinite(r.metrics[key]))return r.metrics[key];
 return null;
}
function historyList(){
 history.replaceChildren();const h=document.createElement('h3');h.textContent='Фотодневник · '+rows.length;history.append(h);
 if(!rows.length){const p=document.createElement('p');p.className='skFine';p.textContent='Здесь появятся сохранённые снимки.';history.append(p);return;}
 rows.forEach(r=>{const b=document.createElement('button');b.type='button';b.className='skRow';const img=document.createElement('img');img.alt='';img.src=r.photo;const span=document.createElement('span');span.textContent='Открыть ›';b.append(img,document.createTextNode(date(r)),span);b.onclick=()=>result(r,true);history.append(b);});
}
function page(html){view.innerHTML=html;status.textContent='';modal.scrollTop=0;historyList();}
function modelPanelMarkup(){
 return `<section class="skModelPanel"><h3>Экспериментальная нейросеть морщин</h3><p class="skFine">Две отдельные модели работают последовательно: BiSeNet выделяет область лица, Attention U-Net строит общую карту пикселей-кандидатов на морщины. ONNX Runtime выбирает доступный исполнитель: WebGPU → WebGL → WASM там, где это поддерживается. На iPhone ONNX использует WebGL с резервом WASM; базовый модуль линейных сигналов отдельно проверяет WebGPU и при необходимости переходит на CPU. Подготовка выполняется на Windows, файлы моделей импортируются в этот браузер и хранятся локально.</p><div id="skModelState" class="skModelState">Проверяю наличие моделей…</div><div class="skModelImportRow"><input class="skModelFileInput" id="skParserFile" type="file" accept="*/*" aria-label="Выбрать файл BiSeNet ONNX"><button type="button" class="skGold" id="skParserImport">Импортировать BiSeNet · разметка лица</button></div><div class="skModelImportRow"><input class="skModelFileInput" id="skWrinkleFile" type="file" accept="*/*" aria-label="Выбрать файл U-Net ONNX"><button type="button" class="skGold" id="skWrinkleImport">Импортировать U-Net · морщины</button></div><div class="skModelButtons"><button type="button" id="skModelRemove" hidden>Удалить обе модели</button></div><p class="skFine">На iPhone нажми нужную кнопку, затем открой «Обзор» в приложении «Файлы». Фильтр типов файлов отключён, чтобы iOS не скрывала неизвестное расширение ONNX. Подойдут только исходные файлы с точными именами, указанными в сообщении после выбора.</p><p class="skFine" id="skModelMessage" role="status" aria-live="polite"></p><details class="skModelDetails"><summary>Лицензия и ограничения</summary><p>Весовые файлы FFHQ-Wrinkle распространяются по CC BY-NC-SA 4.0: только некоммерческое использование, атрибуция и ShareAlike. В карточке модели опубликован validation IoU 0,3254. Это исследовательская модель, не медицинское устройство. Она не устанавливает тип морщины, глубину или клиническую выраженность. Область «гусиных лапок» задаёт геометрия лица, а не отдельный класс нейросети.</p><p>Микролинии, гусиные лапки, тон и текстура дополнительно оцениваются отдельным локальным анализом изображения; это компьютерные визуальные сигналы, а не самостоятельные обученные классификаторы. ONNX-модели весят сотни мегабайт. iOS может ограничивать хранилище и память вкладки; при ошибке памяти удали ONNX-модели и продолжай использовать базовый локальный анализ.</p><p>Фотографии и тензоры не отправляются на сервер. Интернет нужен при первой загрузке движка ONNX Runtime; после этого его файлы кэшируются.</p></details></section>`;
}
function bindModelPanel(){
 const state=el('skModelState'),message=el('skModelMessage'),parserFile=el('skParserFile'),wrinkleFile=el('skWrinkleFile'),parserButton=el('skParserImport'),wrinkleButton=el('skWrinkleImport'),removeButton=el('skModelRemove');
 if(!state||!window.SkinAI)return;
 const fmt=x=>x?`${x.name} · ${(x.bytes/1048576).toFixed(1)} МБ`:'не импортирована';
 const refresh=async()=>{
  const q=await window.SkinAI.getStatus();
  const caps=q.capabilities||window.SkinAI.getCapabilities();
  state.textContent=`Движок ONNX Runtime: ${caps.label}\n${caps.note}\nBiSeNet: ${fmt(q.parser)}\nU-Net: ${fmt(q.wrinkle)}\n${q.installed?'Обе модели установлены · готовы к запуску':'Для нейросетевого анализа импортируй оба ONNX-файла.'}`;
  removeButton.hidden=!(q.parser||q.wrinkle);
 };
 const importOne=(fileInput,button,kind)=>{
  button.onclick=()=>{try{if(typeof fileInput.showPicker==='function')fileInput.showPicker();else fileInput.click();}catch(_){fileInput.click();}};
  fileInput.onchange=async()=>{
   const f=fileInput.files&&fileInput.files[0];fileInput.value='';if(!f)return;
   parserButton.disabled=wrinkleButton.disabled=true;
   message.textContent=`Сохраняю ${kind==='parser'?'BiSeNet':'U-Net'} в локальное хранилище iPhone…`;
   try{
    const q=await window.SkinAI.importModel(f,kind);
    message.textContent=`Файл сохранён. ${q.installed?'Обе модели установлены. Следующий анализ запустит нейросеть.':'Осталось импортировать вторую модель.'}`;
    await refresh();
   }catch(e){message.textContent=e&&e.message?e.message:'Не удалось сохранить модель.';}
   finally{parserButton.disabled=wrinkleButton.disabled=false;}
  };
 };
 importOne(parserFile,parserButton,'parser');
 importOne(wrinkleFile,wrinkleButton,'wrinkle');
 refresh();
 removeButton.onclick=async()=>{
  if(!confirm('Удалить обе ONNX-модели из локального хранилища этого браузера?'))return;
  removeButton.disabled=true;
  try{await window.SkinAI.removeModels();message.textContent='Обе модели удалены. Фото и фотодневник не затронуты.';await refresh();}
  catch(e){message.textContent=e.message||'Не удалось удалить модели.';}
  finally{removeButton.disabled=false;}
 };
}
function profileMarkup(){
 return `<details class="skProfile" id="skProfile" open><summary>Профиль кожи для персональных рекомендаций</summary>
 <label class="skField">Какой у тебя тип кожи?<select id="skSkinType"><option value="unknown">Пока не знаю</option><option value="normal">Нормальная</option><option value="combination">Комбинированная</option><option value="dry">Сухая</option><option value="oily">Жирная</option></select></label>
 <label class="skField">Как кожа реагирует на косметику?<select id="skSensitivity"><option value="unknown">Не знаю / по-разному</option><option value="low">Обычно переносит средства хорошо</option><option value="high">Чувствительная, часто реагирует</option></select></label>
 <fieldset><legend>Какие задачи важнее всего?</legend>${GOALS.map(([key,label])=>`<label class="skCheck"><input type="checkbox" id="goal-${key}"><span>${label}</span></label>`).join('')}</fieldset>
 <button class="skGold skWide" id="skSaveProfile" type="button">Сохранить профиль</button><p class="skFine" id="skProfileStatus" role="status"></p></details>`;
}
function bindProfile(){
 el('skSkinType').value=profile.skinType;el('skSensitivity').value=profile.sensitivity;profile.goals.forEach(k=>{if(el('goal-'+k))el('goal-'+k).checked=true;});el('skSaveProfile').onclick=()=>saveProfile();
}

const TIMELINE_HORIZONS=[{months:1,label:'1 месяц',windowDays:14},{months:3,label:'3 месяца',windowDays:21},{months:6,label:'6 месяцев',windowDays:30}];
function latestComparableRecord(){
 return rows.filter(r=>r&&r.metrics&&!Array.isArray(r.metrics)&&Number.isFinite(r.metrics.toneVariation)&&r.analysisVersion>=2).sort((a,b)=>b.id-a.id)[0]||null;
}
function subtractMonthsSafe(timestamp,months){
 const d=new Date(timestamp),day=d.getDate();d.setDate(1);d.setMonth(d.getMonth()-months);
 const last=new Date(d.getFullYear(),d.getMonth()+1,0).getDate();d.setDate(Math.min(day,last));return d;
}
function timelineBaseline(current,horizon){
 const target=subtractMonthsSafe(current.id,horizon.months),tol=horizon.windowDays*86400000;
 const candidates=rows.filter(r=>r.id<current.id&&r.analysisVersion>=2&&r.metrics&&!Array.isArray(r.metrics)&&Number.isFinite(r.metrics.toneVariation))
  .map(r=>({record:r,distance:Math.abs(r.id-target.getTime())}))
  .filter(x=>x.distance<=tol).sort((a,b)=>a.distance-b.distance);
 return {target,record:candidates[0]?.record||null,distance:candidates[0]?.distance??null};
}
function timelineSignalDelta(current,baseline,key){
 const modelValue=(r,k)=>{
  const a=r.wrinkleAI;if(!a||!a.ready||!a.regions)return null;
  const pct=n=>Number.isFinite(a.regions[n]?.segmentedPixelPct)?a.regions[n].segmentedPixelPct:null;
  if(k==='wrinkleMaskPct')return Number.isFinite(a.segmentedPixelPct)?a.segmentedPixelPct:null;
  if(k==='wrinkleCrowFeetPct'){const v=[pct('crowFeetLeft'),pct('crowFeetRight')].filter(Number.isFinite);return v.length?v.reduce((x,y)=>x+y,0)/v.length:null;}
  if(k==='wrinkleForeheadPct')return pct('forehead');
  if(k==='wrinkleGlabellaPct')return pct('glabella');
  if(k==='wrinkleNasolabialPct'){const v=[pct('nasolabialLeft'),pct('nasolabialRight')].filter(Number.isFinite);return v.length?v.reduce((x,y)=>x+y,0)/v.length:null;}
  return null;
 };
 const get=r=>key==='toneVariation'?r.metrics[key]:key.startsWith('wrinkle')?modelValue(r,key):r.metrics.skinFeatures?.[key];
 const a=get(current),b=get(baseline);return Number.isFinite(a)&&Number.isFinite(b)?a-b:null;
}
function timelineMarkup(){
 const current=latestComparableRecord();
 if(!current)return `<section class="skTimeline"><h3>Динамика за 1, 3 и 6 месяцев</h3><p class="skFine">После первого нового снимка появится точка отсчёта. Для сравнения нужны сохранённые фотографии, сделанные в сопоставимых условиях.</p></section>`;
 const cards=TIMELINE_HORIZONS.map(h=>{
  const match=timelineBaseline(current,h),base=match.record,target=match.target;
  if(!base)return `<article class="skTimelineCard"><div class="skTimelineTop"><b>${h.label}</b><span>Нет снимка</span></div><p>Нужен снимок примерно ${target.toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric'})} (допуск ±${h.windowDays} дн.).</p></article>`;
  const comparable=qualityComparable(current,base),off=Math.round((base.id-target.getTime())/86400000);
  if(!comparable)return `<article class="skTimelineCard"><div class="skTimelineTop"><b>${h.label}</b><span>Сравнение ограничено</span></div><p>Найден снимок ${date(base)}, но свет, резкость или масштаб лица отличаются. Количественные изменения не показываются.</p><button type="button" class="skTimelineOpen" data-snapshot="${base.id}">Открыть фотографии</button></article>`;
  const defs=[['toneVariation','Разброс яркости на щеках','условных ед.'],['crowFeetLinePct','Тонкие детали у внешних уголков глаз','из 100 точек'],['foreheadLinePct','Тонкие детали на лбу','из 100 точек'],['cheekTextureEdgePct','Детали текстуры щёк','из 100 точек']];
  if(current.wrinkleAI?.ready&&base.wrinkleAI?.ready){defs.push(['wrinkleMaskPct','Пиксели, подсвеченные моделью на лице','п.п. из 100'],['wrinkleCrowFeetPct','Подсветка в боковых зонах глаз','п.п. из 100'],['wrinkleForeheadPct','Подсветка на лбу','п.п. из 100'],['wrinkleGlabellaPct','Подсветка между бровями','п.п. из 100'],['wrinkleNasolabialPct','Подсветка в носогубных зонах','п.п. из 100']);}
  const values=defs.map(([key,label,unit])=>{const delta=timelineSignalDelta(current,base,key);if(delta===null)return '';return `<li><span>${label}</span><b>${delta>0?'+':''}${delta.toFixed(2)} ${unit}</b></li>`;}).join('');
  return `<article class="skTimelineCard"><div class="skTimelineTop"><b>${h.label}</b><span>Сопоставимость пройдена</span></div><p>Базовый снимок: ${date(base)}${off?` · отклонение от срока ${off>0?'+':''}${off} дн.`:''}</p><ul>${values||'<li>Нет общих измерений.</li>'}</ul><button type="button" class="skTimelineOpen" data-snapshot="${base.id}">Посмотреть сравнение</button></article>`;
 }).join('');
 return `<section class="skTimeline"><h3>Динамика за 1, 3 и 6 месяцев</h3><p class="skFine">Текущая точка — ${date(current)}. Изменения отражают разницу между изображениями, а не клиническое улучшение или ухудшение кожи.</p><div class="skTimelineGrid">${cards}</div><p class="skFine">Автоматически выбирается ближайший снимок к контрольной дате. Если условия съёмки не совпадают, приложение скрывает численную разницу.</p></section>`;
}
function bindTimeline(){
 document.querySelectorAll('#skView .skTimelineOpen').forEach(button=>button.onclick=()=>{
  const current=latestComparableRecord(),baselineId=Number(button.dataset.snapshot);
  if(current&&rows.some(r=>r.id===baselineId))result(current,true,baselineId);
 });
}

function home(){
 page(`<div class="skIntro"><svg viewBox="0 0 140 144" fill="none" stroke="#dfbd99" stroke-width="1.7" stroke-linecap="round"><path d="M8 36V14H31M109 14H132V36M8 108V130H31M109 130H132V108"/><path d="M70 10C21 10 20 61 34 100Q51 133 70 134Q89 133 106 100C120 61 119 10 70 10Z"/><path d="M40 57q10-6 21 0m18 0q11-6 21 0M41 66q10 8 20 0m18 0q10 8 20 0M70 70l-4 17 7 1m-15 16q12 7 24 0"/><path d="M17 79h106" stroke-dasharray="2 5"/><g fill="#e1c4a4"><circle cx="41" cy="79" r="3"/><circle cx="99" cy="79" r="3"/></g></svg><strong>Снимок анфас</strong></div>
 <p>Посмотри прямо в камеру, расслабь лицо. Сними очки и отключи фильтры. Для сравнения используй одинаковое расстояние, мягкий свет и одинаковое выражение лица.</p>
 ${profileMarkup()}
 ${modelPanelMarkup()}
 <h3>Что анализирует приложение</h3><div class="skFeatureList"><div><b>Микролинии и морщинки</b><span>Кандидаты тонких линейных структур на нескольких масштабах.</span></div><div><b>Гусиные лапки</b><span>Отдельные зоны слева и справа от внешних уголков глаз.</span></div><div><b>Тон лица</b><span>Неоднородность яркости и цветовые различия на щеках и лбу.</span></div><div><b>Текстура</b><span>Локальные границы и микрорельеф на участках щёк.</span></div><div><b>Зоны лица</b><span>Лоб, межбровье, область глаз, носогубные участки и подбородок.</span></div><div><b>Динамика</b><span>Сравнение снимков через 1, 3 и 6 месяцев при сходных условиях.</span></div></div>
 <p class="skFine">Тип кожи и задачи указываются тобой, а не угадываются по фотографии. Фото не позволяет достоверно измерить увлажнённость, жирность, эластичность, глубину морщин, коллаген или размер пор. Это не медицинская диагностика.</p>
 ${timelineMarkup()}`);
 bindProfile();bindTimeline();bindModelPanel();
}
function buildRecommendations(r,t){
 const out=[],goals=profile.goals,skin=profile.skinType,sensitive=profile.sensitivity==='high';
 if(skin==='dry')out.push(['Базовый уход','Выбирай мягкое очищение и крем с глицерином, церамидами или скваланом. Наноси увлажняющий крем на слегка влажную кожу.']);
 else if(skin==='oily')out.push(['Базовый уход','Подойдут мягкое очищение и лёгкий некомедогенный увлажняющий крем. Не пересушивай кожу частым умыванием.']);
 else if(skin==='combination')out.push(['Базовый уход','Используй мягкое очищение и лёгкий увлажняющий крем; на более сухие участки можно наносить дополнительный слой.']);
 else if(skin==='normal')out.push(['Базовый уход','Сохраняй простую регулярную схему: мягкое очищение, увлажнение и ежедневная защита от солнца.']);
 else out.push(['Базовый уход','Начни с простой базовой схемы: мягкое очищение, подходящий увлажняющий крем и ежедневная защита от солнца.']);
 if(goals.includes('lines')){out.push(['Мелкие морщины','Главная ежедневная мера — солнцезащита широкого спектра SPF 30 или выше. Увлажняющий крем может временно сделать мелкие линии менее заметными. Фото не измеряет глубину морщин.']);const f=r.metrics?.skinFeatures;if(f&&Number.isFinite(f.crowFeetLinePct))out.push(['Область гусиных лапок',`В боковых зонах вокруг глаз линейный отклик появился примерно в ${f.crowFeetLinePct.toFixed(1)} из 100 проверенных точек изображения. Это могут быть не только морщинки, но и тени, поры или волоски. Сравнивай только одинаково снятые фото. Не наноси активные средства близко к глазам, если это не разрешено инструкцией производителя.`]);}
 if(goals.includes('lines')&&r.wrinkleAI?.ready){const v=[r.wrinkleAI.regions?.crowFeetLeft?.segmentedPixelPct,r.wrinkleAI.regions?.crowFeetRight?.segmentedPixelPct].filter(Number.isFinite);if(v.length){const eye=v.reduce((a,b)=>a+b,0)/v.length;out.push(['Нейросетевое наблюдение · область глаз',`В двух боковых зонах вокруг глаз доля пикселей, выделенных исследовательской моделью, составляет в среднем ${eye.toFixed(2)}%. Это техническая характеристика маски, не оценка выраженности морщин. Сохрани снимок как исходную точку и повтори фото при том же освещении через 1–3 месяца. Не меняй интенсивность процедур только по этому числу.`]);}}
 if(goals.includes('hydration'))out.push(['Сухость и стянутость','Оценивай этот пункт по ощущениям, а не по фото. После мягкого очищения наноси увлажняющий крем; при стойком шелушении или жжении сократи число активных средств.']);
 if(goals.includes('tone'))out.push(['Неравномерный тон','Ежедневно используй SPF 30+ и избегай намеренного загара. Не добавляй сразу несколько осветляющих активов; новые средства вводи по одному и прекращай при раздражении.']);
 if(goals.includes('redness'))out.push(['Покраснение и реактивность','Предпочитай средства без отдушек и простую формулу. Избегай скрабов и агрессивного сочетания активов. Стойкое покраснение, боль или воспаление стоит обсудить с дерматологом.']);
 if(goals.includes('eyes'))out.push(['Область под глазами','Разница яркости на снимке не определяет причину тёмных кругов: на неё влияют свет, анатомия и сосудистый рисунок. Не наноси активные средства близко к глазам без указания производителя.']);
 if(goals.includes('texture'))out.push(['Визуальная текстура','Поддерживай регулярное мягкое очищение и увлажнение. Показатель микроконтраста зависит от резкости и камеры, поэтому сам по себе не доказывает наличие или изменение пор.']);
 if(sensitive)out.push(['Чувствительность','Выбирай средства без отдушек, вводи по одному и сначала тестируй на небольшом участке. При жжении, отёке или выраженном раздражении прекрати применение.']);
 else if(profile.sensitivity==='unknown')out.push(['Проверка переносимости','Любое новое средство вводи по одному и наблюдай за реакцией несколько дней; при склонности к раздражению выбирай формулы без отдушек.']);
 if(t){
  const a=metricValue(r,'toneVariation'),b=metricValue(t,'toneVariation'),quality=qualityComparable(r,t);
  if(a!==null&&b!==null&&quality){const delta=a-b;out.push(['Сравнение снимков',Math.abs(delta)<.8?'Показатель неоднородности яркости на двух снимках близок. Это наблюдение о фотографиях, а не оценка улучшения или ухудшения кожи.':`На текущем кадре показатель неоднородности яркости ${delta>0?'выше':'ниже'} на ${Math.abs(delta).toFixed(1)} условной единицы. Проверь одинаковость света и экспозиции; не трактуй это как клиническое изменение.`]);}
 }
 out.push(['План с прибором','Не меняй частоту и интенсивность Panasonic EH-SR90 или ReadySkin nanoSkin по результатам фотоанализа. Соблюдай руководство именно выбранного прибора и пропускай процедуру при раздражении, повреждении или активном воспалении кожи.']);
 return out;
}
function qualityComparable(a,b){
 const x=a.metrics?.photoQuality,y=b.metrics?.photoQuality;if(!x||!y)return false;
 const base=Math.abs(x.brightness-y.brightness)<8&&Math.abs(x.sharpness-y.sharpness)<3&&Math.abs(x.clipped-y.clipped)<.08;
 if(!base)return false;
 if(Number.isFinite(x.faceScale)&&Number.isFinite(y.faceScale))return Math.abs(x.faceScale-y.faceScale)/Math.max(x.faceScale,y.faceScale)<.12;
 return true;
}
function renderVisionSignals(r,t){
 const f=r.metrics?.skinFeatures;if(!f)return `<section class="skRecommendations"><h3>Локальный анализ деталей</h3><p class="skFine">Для этого снимка доступен только предыдущий формат анализа.</p></section>`;
 const old=t?.metrics?.skinFeatures;
 const delta=(key)=>{const a=f[key],b=old?.[key];return Number.isFinite(a)&&Number.isFinite(b)&&qualityComparable(r,t)?` · изменение ${a-b>0?'+':''}${(a-b).toFixed(1)} из 100`:'';};
 const defs=[
  ['crowFeetLinePct','Гусиные лапки','Точки в боковых зонах глаз, где заметны тонкие линейные детали'],
  ['foreheadLinePct','Лоб','Точки в зоне лба с линейными деталями'],
  ['glabellaLinePct','Межбровье','Точки между бровями с линейными деталями'],
  ['nasolabialLinePct','Носогубные зоны','Точки по бокам носа и рта с линейными деталями'],
  ['cheekTextureEdgePct','Мелкие детали на щеках','Точки с заметными границами светотени и текстуры']
 ];
 const cards=defs.map(([key,title,desc])=>{
  const v=f[key];if(!Number.isFinite(v))return '';
  const n=Math.max(0,Math.min(100,v));
  return `<div class="skMetric skSignalMetric"><span>${title}</span><b>${n.toFixed(1).replace('.',',')} из 100</b><div class="skSignalTrack"><i style="width:${n}%"></i></div><small>${desc}${delta(key)}. Это точки изображения, а не число морщин.</small></div>`;
 }).join('');
 const zoneNames={forehead:'Лоб',underLeft:'Под левым глазом',underRight:'Под правым глазом',cheekLeft:'Левая щека',cheekRight:'Правая щека',nose:'Нос',chin:'Подбородок',crowFeetLeft:'Гусиная лапка · слева',crowFeetRight:'Гусиная лапка · справа',glabella:'Межбровье',nasolabialLeft:'Носогубная зона · слева',nasolabialRight:'Носогубная зона · справа'};
 const zoneRows=Object.entries(f.regions||{}).map(([name,z])=>{
  if(!z||typeof z!=='object')return '';
  const micro=Number.isFinite(z.microLinePct)?`${z.microLinePct.toFixed(1).replace('.',',')} из 100`: '—';
  const texture=Number.isFinite(z.edgeDensityPct)?`${z.edgeDensityPct.toFixed(1).replace('.',',')} из 100`: '—';
  return `<div class="skZoneRow"><b>${zoneNames[name]||name}</b><span>Тонкие детали: ${micro} · границы текстуры: ${texture}</span></div>`;
 }).join('');
 const engine=f.backend==='webgpu'?'WebGPU · ускорение видеопроцессором':`Резервный режим CPU${f.faceDetectorBackend==='webgl'?' · распознавание лица на WebGL':''}`;
 return `<section class="skRecommendations"><h3>Тонкие линии и текстура</h3><p class="skFine">Этот анализ ищет на фото тонкие линейные и текстурные детали. Число «из 100» означает долю проверенных точек изображения, в которых алгоритм заметил такой рисунок. Это не подсчёт морщин: похожий отклик дают поры, волоски, тени, складки, макияж и резкость камеры.</p><div class="skMetricGrid">${cards}</div><h3>По участкам лица</h3><div class="skZoneList">${zoneRows}</div><p class="skFine">${engine} · обработано ${f.sampledPixels||0} точек · ${f.processingMs||0} мс. Снимок и вычисления остаются на устройстве.</p></section>`;
}
function renderWrinkleModel(r,t){
 const a=r.wrinkleAI;
 if(!a||!a.ready){
  const message=a&&a.reason?a.reason:'Для этого снимка нет результата нейросетевой сегментации.';
  return `<section class="skRecommendations"><h3>Нейросетевая подсветка</h3><p class="skFine">${message}</p><p class="skFine">Базовый локальный анализ деталей при этом продолжает работать.</p></section>`;
 }
 const names={forehead:'Лоб',underLeft:'Под левым глазом',underRight:'Под правым глазом',cheekLeft:'Левая щека',cheekRight:'Правая щека',nose:'Нос',chin:'Подбородок',crowFeetLeft:'Гусиная лапка · слева',crowFeetRight:'Гусиная лапка · справа',glabella:'Межбровье',nasolabialLeft:'Носогубная зона · слева',nasolabialRight:'Носогубная зона · справа'};
 const previous=t&&t.wrinkleAI&&t.wrinkleAI.ready&&qualityComparable(r,t)?t.wrinkleAI:null;
 const sorted=Object.entries(a.regions||{}).sort((x,y)=>(Number(y[1]?.segmentedPixelPct)||0)-(Number(x[1]?.segmentedPixelPct)||0));
 const rows=sorted.map(([key,v])=>{
  const old=previous&&previous.regions&&previous.regions[key]&&Number.isFinite(previous.regions[key].segmentedPixelPct)?previous.regions[key].segmentedPixelPct:null;
  const delta=Number.isFinite(old)&&Number.isFinite(v.segmentedPixelPct)?` · изменение ${v.segmentedPixelPct-old>0?'+':''}${(v.segmentedPixelPct-old).toFixed(1).replace('.',',')} п.п.`:'';
  const pct=v&&Number.isFinite(v.segmentedPixelPct)?Math.max(0,Math.min(100,v.segmentedPixelPct)):0;
  const shown=v&&Number.isFinite(v.segmentedPixelPct)?`${pct.toFixed(1).replace('.',',')}% пикселей зоны`:'нет данных';
  return `<div class="skModelZone"><div class="skModelZoneTop"><b>${names[key]||key}</b><span>${shown}${delta}</span></div><div class="skSignalTrack"><i style="width:${pct}%"></i></div></div>`;
 }).join('');
 const overlay=a.overlayUrl?`<div class="skModelImage"><img src="${r.photo}" alt="Выровненное фото лица"><img id="skAIOverlay" src="${a.overlayUrl}" alt="Контрастная фуксиевая подсветка пикселей, выделенных нейросетью"></div><button type="button" class="skOverlayToggle" id="skToggleOverlay">Скрыть подсветку</button><div class="skOverlayLegend"><i aria-hidden="true"></i><span>Яркая фуксия и светлый контур — участки, которые нейросеть отметила как возможные морщиноподобные структуры.</span></div>`:'';
 const fallbackNotes=Array.isArray(a.fallbackNotes)?a.fallbackNotes.map(x=>String(x).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))).join(' · '):'';
 const total=Number.isFinite(a.segmentedPixelPct)?Math.max(0,Math.min(100,a.segmentedPixelPct)):0;
 return `<section class="skRecommendations skModelResult"><h3>Что подсветила нейросеть</h3><p class="skFine">Посмотри на ярко-розовую карту. Она показывает пиксели, которые модель сочла похожими на морщиноподобные детали. Это не точные контуры морщин и не оценка их глубины или выраженности.</p>${overlay}<div class="skPlainResult"><b>На всём лице отмечено примерно ${total.toFixed(1).replace('.',',')}% пикселей</b><span>Речь о доле пикселей внутри маски лица, а не о проценте кожи с морщинами.</span></div><h3>Какие зоны модель отметила чаще</h3><p class="skFine">Список расположен от большей доли подсветки к меньшей. Он помогает ориентироваться на этом снимке, но не показывает, где морщины глубже.</p><div class="skModelZoneList">${rows}</div><div class="skReadNote"><b>Важно понимать</b><p>Модель может подсвечивать не только морщинки, но и поры, складки мимики, волоски, тени, макияж и шум камеры. «Гусиные лапки», лоб и носогубные зоны здесь — области фотографии, а не отдельные распознанные классы.</p><p>Чтобы сравнивать снимки, используй одинаковые освещение, расстояние, ракурс и выражение лица.</p></div><details class="skModelDetails"><summary>Технические сведения (можно не открывать)</summary><p>Модели: ${a.modelTitle}. Время: ${Number(a.inferenceMs||0)} мс; BiSeNet ${Number(a.parserMs||0)} мс; U-Net ${Number(a.wrinkleMs||0)} мс.</p><p>Исполнители: ${a.backendLabel||'ONNX Runtime'}; порядок проверки: ${a.backendPlan||'автоматический выбор'}. ${fallbackNotes?'Резервный переход: '+fallbackNotes+'.':''}</p><p>Опубликованный validation IoU исходной модели: ${a.validationIoU}. Лицензия весов: ${a.modelLicense}. ${a.note||''}</p></details></section>`;
}
function renderRec(r,t){
 const recs=buildRecommendations(r,t);
 return `<section class="skRecommendations"><h3>Персональные рекомендации</h3><p class="skFine">Основа рекомендаций — твой профиль и отмеченные цели. Фото используется только как дополнительное наблюдение.</p>${recs.map(([title,body])=>`<article><b>${title}</b><p>${body}</p></article>`).join('')}</section>`;
}
function metricCard(title,value,sub){return `<div class="skMetric"><span>${title}</span><b>${value}</b><small>${sub}</small></div>`;}
function renderMetrics(r,t){
 if(!r.metrics||Array.isArray(r.metrics))return metricCard('Формат анализа','Старая запись','Для новых снимков доступны понятные пояснения.');
 const tone=Number(r.metrics.toneVariation),under=Number(r.metrics.underEyeDifference),side=Number(r.metrics.cheekAsymmetry);
 const spread=Number.isFinite(tone)?(tone<3?'Небольшие различия':tone<7?'Есть различия':'Заметные различия'):'Недостаточно данных';
 let underText='Яркость похожа на щёки';
 if(Number.isFinite(under)&&under>3)underText='На фото темнее щёк';
 else if(Number.isFinite(under)&&under< -3)underText='На фото светлее щёк';
 const lightText=!Number.isFinite(side)?'Недостаточно данных':side<3?'Свет слева и справа похож':side<7?'Есть небольшая разница света':'Щёки освещены заметно по-разному';
 const cards=[];
 if(Number.isFinite(tone))cards.push(metricCard('Ровность тона на фото',spread,'Сравнивается яркость разных участков щёк. Это зависит от света и не измеряет пигментацию.'));
 if(Number.isFinite(under))cards.push(metricCard('Область под глазами',underText,'Сравнение яркости участка под глазами со щеками. Не определяет причину тёмных кругов.'));
 if(Number.isFinite(side))cards.push(metricCard('Освещение щёк',lightText,'Показывает разницу света между сторонами лица на этом кадре, а не природную асимметрию кожи.'));
 if(!cards.length)cards.push(metricCard('Наблюдения','Недостаточно данных','Попробуй повторить фото при мягком равномерном свете.'));
 return cards.join('');
}
function result(r,saved,initialComparisonId=null){
 const others=rows.filter(t=>t.id!==r.id).sort((a,b)=>b.id-a.id);
 page(`<h3>${saved?date(r):'Снимок готов'}</h3>
 <div class="skPic"><img alt="Выровненное фото" src="${r.photo}"><img hidden id="skBefore" alt="Второй кадр"><svg id="skZones" viewBox="0 0 480 480">${Object.values(ZONES).map(z=>'<rect x="'+z[0]+'" y="'+z[1]+'" width="'+z[2]+'" height="'+z[3]+'" fill="#fff1d71a" rx="12" stroke="#fff4e0" stroke-width="2" stroke-dasharray="6 4"/>').join('')}</svg></div>
 ${others.length?`<label class="skField">Сравнить с фото<select id="skOther"><option value="">Выбери дату</option>${others.map(t=>'<option value="'+t.id+'">'+date(t)+'</option>').join('')}</select></label><div hidden id="skSlider"><small>Слева — выбранное фото, справа — открытое</small><input type="range" min="0" max="100" value="50" aria-label="Граница сравнения" id="skRange"></div>`:''}
 <div id="skWarn" class="skNotice"></div>
 <section class="skReadNote skResultGuide"><b>Как читать этот экран</b><p>Цветная подсветка показывает места, которые алгоритм считает похожими на тонкие линии. Числа описывают рисунок на фотографии, а не количество морщин, их глубину или состояние кожи в медицинском смысле.</p><p>Результат зависит от света, фокуса, макияжа, мимики и камеры. Сравнивай только похожие снимки.</p></section>
 <h3>Что видно на фотографии</h3><div class="skMetricGrid" id="skMetrics">${renderMetrics(r,null)}</div>
 <p class="skFine">Показатели тона и текстуры описывают фотографию. Кандидаты линейных структур помогают искать тонкие линии, включая область гусиных лапок, но пока не измеряют клиническую глубину морщин и не отличают каждую морщинку от пор, волос или тени. Для сравнения используй одинаковую камеру, свет, расстояние и выражение лица.</p>
 <div id="skVisionSignals"></div>
 <div id="skWrinkleModel"></div>
 <div id="skPersonal"></div>
 <div class="skPair"><button class="skGold" id="skKeep">${saved?'Удалить фото':'Сохранить'}</button><button id="skBack">${saved?'Назад':'Отменить'}</button></div><p role="status" id="skInfo"></p>`);
 function update(t){
  const warning=[...(r.warnings||[])];
  if(t){if(!qualityComparable(r,t))warning.push('Условия съёмки различаются или кадры относятся к старому формату. Количественное сравнение ненадёжно.');else warning.push('Условия съёмки похожи. Разница между кадрами остаётся ориентировочной, не медицинским выводом.');}
  el('skWarn').textContent=warning.join(' ')||(t?'Рамки показывают анализируемые области.':'Кадр прошёл базовую проверку качества. Рамки показывают анализируемые области.');
  el('skMetrics').innerHTML=renderMetrics(r,t);
  el('skVisionSignals').innerHTML=renderVisionSignals(r,t);
  el('skWrinkleModel').innerHTML=renderWrinkleModel(r,t);
  const overlayToggle=el('skToggleOverlay');
  if(overlayToggle)overlayToggle.onclick=()=>{const layer=el('skAIOverlay');if(!layer)return;layer.hidden=!layer.hidden;overlayToggle.textContent=layer.hidden?'Показать подсветку':'Скрыть подсветку';};
  el('skPersonal').innerHTML=renderRec(r,t);
 }
 update();
 if(others.length&&el('skOther')){
  const range=el('skRange'),before=el('skBefore');
  range.oninput=()=>before.style.clipPath='inset(0 '+(100-range.value)+'% 0 0)';
  el('skOther').onchange=ev=>{const t=others.find(o=>o.id===+ev.target.value);before.hidden=el('skSlider').hidden=!t;el('skZones').style.display=t?'none':'';if(t){before.src=t.photo;range.value=50;range.oninput();}update(t);};
  if(initialComparisonId&&others.some(o=>o.id===initialComparisonId)){el('skOther').value=String(initialComparisonId);el('skOther').onchange({target:el('skOther')});}
 }
 el('skBack').onclick=home;
 el('skKeep').onclick=async ev=>{
  if(saved&&!confirm('Удалить этот снимок и его показатели из дневника?'))return;
  ev.target.disabled=true;
  try{await database(saved?'delete':'put',saved?r.id:r);rows=await database('getAll');rows.sort((a,b)=>b.id-a.id);if(!modal.open)return;if(saved)home();else{result(r,true);el('skInfo').textContent='Сохранено на устройстве.';}}
  catch{ev.target.disabled=false;el('skInfo').textContent='Не удалось изменить дневник. Проверь доступ к хранилищу и свободное место.';}
 };
}
el('skinStart').onclick=async()=>{
 modal.showModal();const token=++session;home();
 try{const data=await database('getAll');if(token===session){rows=data.sort((a,b)=>b.id-a.id);home();}}
 catch{status.textContent='Хранилище недоступно. Анализ работает без сохранения.';}
};
el('skClose').onclick=()=>modal.close();
modal.onclose=()=>{session++;rows=[];view.replaceChildren();history.replaceChildren();status.textContent='';el('skPick').hidden=false;};
function safeText(value){return String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));}
function showAnalysisError(error){
 const message=error&&error.message?error.message:'Не удалось завершить обработку изображения.';
 page(`<section class="skRecommendations"><h3>Не удалось завершить анализ</h3><p class="skFine">Приложение сохранило основную часть экрана и не закрыло раздел анализа. Проверь, что фото чёткое, лицо анфас и на устройстве достаточно свободной памяти.</p><p class="skFine"><b>Сообщение:</b> ${safeText(message.slice(0,500))}</p><div class="skPair"><button class="skGold" id="skRetryPhoto" type="button">Выбрать другое фото</button><button id="skBackSafe" type="button">На главную</button></div></section>`);
 el('skRetryPhoto').onclick=()=>el('skFile').click();
 el('skBackSafe').onclick=home;
}
function showMinimalResult(record,error){
 page(`<h3>Фото обработано</h3><div class="skModelImage"><img src="${record&&record.photo?record.photo:''}" alt="Обработанная фотография"></div><section class="skRecommendations"><h3>Основной анализ завершён</h3><p class="skFine">Не удалось отобразить все карточки результатов. Снимок обработан, но подробная визуализация временно скрыта, чтобы приложение не возвращало тебя на главную.</p><p class="skFine">Техническое сообщение: ${safeText(error&&error.message?error.message:'ошибка отображения результата').slice(0,400)}</p><button class="skGold" id="skBackSafe" type="button">Вернуться к анализу кожи</button></section>`);
 el('skBackSafe').onclick=home;
}
for(const [button,input] of [['skCamera','skShot'],['skAlbum','skFile']]){
 el(button).onclick=()=>el(input).click();
 el(input).onchange=async e=>{
  const file=e.target.files[0];if(!file)return;e.target.value='';const token=++session;
  page('<h3>Обрабатываю фото локально на устройстве…</h3>');history.replaceChildren();el('skPick').hidden=true;
  try{
   const record=await scan(file);
   if(session===token){try{result(record,false);}catch(renderError){if(session===token)showMinimalResult(record,renderError);}}
  }
  catch(err){if(session===token)showAnalysisError(err);}
  finally{if(session===token)el('skPick').hidden=false;}
 };
}
})();
