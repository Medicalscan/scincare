(()=>{
'use strict';
const el=id=>document.getElementById(id), modal=el('skin'), view=el('skView'), status=el('skStatus'), history=el('skHistory');
let rows=[],db,net,session=0;
const date=r=>new Date(r.id).toLocaleString('ru-RU',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
async function database(op,arg){
 if(!db) db=await new Promise((ok,no)=>{
 const req=indexedDB.open('care-photo-diary',1);
 req.onupgradeneeded=()=>req.result.createObjectStore('photos',{keyPath:'id'});
 req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error);
 });
 return new Promise((ok,no)=>{
 const tx=db.transaction('photos',op==='getAll'?'readonly':'readwrite'), store=tx.objectStore('photos');
 const req=op==='getAll'?store.getAll():store[op](arg);
 tx.oncomplete=()=>ok(req.result);tx.onabort=()=>no(tx.error);
 });
}
function loadAI(){
 if(!net)net=(async()=>{
 if(!window.faceapi)await new Promise((ok,no)=>{const s=document.createElement('script');s.src='./model/face-api.js';s.onload=ok;s.onerror=no;document.head.append(s)});
 const f=window.faceapi;
 await f.tf.setBackend('cpu');await f.tf.ready();
 await Promise.all([f.nets.tinyFaceDetector.loadFromUri('./model'),f.nets.faceLandmark68TinyNet.loadFromUri('./model')]);
 return f;
 })().catch(e=>{net=null;throw e});
 return net;
}
const zones=[[112,199,76,34],[292,199,76,34],[95,247,78,59],[307,247,78,59]];
function stats(ctx,x,y,w,h){
 const a=ctx.getImageData(x,y,w,h).data,g=new Float32Array(w*h);
 let lum=0,red=0,edge=0,sharp=0,clip=0;
 for(let i=0;i<g.length;i++){
 const j=i*4,r=a[j],b=a[j+1],c=a[j+2];
 g[i]=.299*r+.587*b+.114*c;lum+=g[i];red+=100*(r-b)/(r+b+c+1);clip+=g[i]>245||g[i]<12?1:0;
 }
 for(let j=1;j<h-1;j++)for(let k=1;k<w-1;k++){
 const i=j*w+k;edge+=Math.abs(g[i+1]-g[i-1])+Math.abs(g[i+w]-g[i-w]);
 sharp+=Math.abs(4*g[i]-g[i-1]-g[i+1]-g[i-w]-g[i+w]);
 }
 return {light:lum/g.length,red:red/g.length,edge:edge/(2*(w-2)*(h-2)),sharp:sharp/((w-2)*(h-2)),clip:clip/g.length};
}
function fail(msg){throw Object.assign(new Error(msg),{friendly:true})}
async function scan(file){
 const img=new Image(),url=URL.createObjectURL(file);
 try{img.src=url;await img.decode()}catch{fail('Не удалось открыть фото. Выбери JPEG или PNG.')}finally{URL.revokeObjectURL(url)}
 const src=document.createElement('canvas'),scale=Math.min(1,1440/Math.max(img.width,img.height));
 src.width=Math.round(img.width*scale);src.height=Math.round(img.height*scale);src.getContext('2d').drawImage(img,0,0,src.width,src.height);
 const f=await loadAI();
 const faces=await f.detectAllFaces(src,new f.TinyFaceDetectorOptions({inputSize:512,scoreThreshold:.45})).withFaceLandmarks(true);
 if(!faces.length)fail('Лицо не найдено. Посмотри прямо в камеру и подойди к окну.');
 if(faces.length>1)fail('В кадре несколько лиц. Выбери одиночный портрет.');
 const p=faces[0].landmarks.positions;
 const center=i=>p.slice(i,i+6).reduce((a,v)=>[a[0]+v.x/6,a[1]+v.y/6],[0,0]);
 const [x,y]=center(36),[u,v]=center(42),d=Math.hypot(u-x,v-y),angle=Math.atan2(v-y,u-x);
 if(d<95)fail('Лицо слишком далеко. Сними портрет крупнее.');
 if(Math.abs(angle)>.3||Math.abs((p[30].x-(x+u)/2)*Math.cos(angle)+(p[30].y-(y+v)/2)*Math.sin(angle))>.22*d)fail('Для сравнения нужен снимок анфас. Держи голову прямо.');
 const canvas=document.createElement('canvas');canvas.width=canvas.height=480;
 const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.fillStyle='#201912';ctx.fillRect(0,0,480,480);
 ctx.translate(240,170);ctx.scale(170/d,170/d);ctx.rotate(-angle);ctx.translate(-(x+u)/2,-(y+v)/2);ctx.drawImage(src,0,0);
 const [a,b,c,e]=zones.map(z=>stats(ctx,...z)),light=(c.light+e.light)/2,sharp=stats(ctx,100,148,280,52).sharp;
 const warnings=[];
 if(light<50||light>216||Math.max(c.clip,e.clip)>.1)warnings.push('Проверь экспозицию кадра.');
 if(Math.abs(c.light-e.light)>26)warnings.push('Одна сторона лица освещена сильнее другой.');
 if(sharp<2.2||d<140)warnings.push('Детали могут быть размыты. Сними лицо крупнее и проверь фокус.');
 return {id:Date.now(),photo:canvas.toDataURL('image/jpeg',.91),light,sharp,warnings,metrics:[(a.edge+b.edge)/2,(c.edge+e.edge)/2,(c.red+e.red)/2,light]};
}
function page(html){
 view.innerHTML=html;status.textContent='';modal.scrollTop=0;
 history.innerHTML='<h3>Фотодневник · '+rows.length+'</h3>'+ (rows.length?'':'<p class="skFine">Здесь появятся сохранённые снимки.</p>');
 rows.forEach(r=>{const b=document.createElement('button');b.className='skRow';b.innerHTML='<img alt="" src="'+r.photo+'">'+date(r)+'<span>Открыть ›</span>';b.onclick=()=>result(r,true);history.append(b)});
}
function home(){
 page(`<div class="skIntro"><svg viewBox="0 0 140 144" fill="none" stroke="#dfbd99" stroke-width="1.7" stroke-linecap="round"><path d="M8 36V14H31M109 14H132V36M8 108V130H31M109 130H132V108"/><path d="M70 10C21 10 20 61 34 100Q51 133 70 134Q89 133 106 100C120 61 119 10 70 10Z"/><path d="M40 57q10-6 21 0m18 0q11-6 21 0M41 66q10 8 20 0m18 0q10 8 20 0M70 70l-4 17 7 1m-15 16q12 7 24 0"/><path d="M17 79h106" stroke-dasharray="2 5"/><g fill="#e1c4a4"><circle cx="41" cy="79" r="3"/><circle cx="99" cy="79" r="3"/></g></svg><strong>Снимок анфас</strong></div>
 <p>Посмотри прямо в камеру, расслабь лицо. Сними очки и отключи фильтры. Для сравнения выбирай одно и то же место с мягким светом.</p>
 <p class="skFine">Нейросеть находит лицо и выравнивает кадр. Приложение сравнивает цвет и контраст участков под глазами и на щеках. Глубину морщин и увлажнённость по фото определить нельзя.</p>`);
}
function result(r,saved){
 const others=rows.filter(t=>t.id!==r.id);
 page(`<h3>${saved?date(r):'Снимок готов'}</h3>
 <div class="skPic"><img alt="Выровненное фото" src="${r.photo}"><img hidden id="skBefore" alt="Второй кадр"><svg id="skZones" viewBox="0 0 480 480">${zones.map(z=>'<rect x="'+z[0]+'" y="'+z[1]+'" width="'+z[2]+'" height="'+z[3]+'" fill="#fff1d71a" rx="14" stroke="#fff4e0" stroke-width="2" stroke-dasharray="6 4"/>').join('')}</svg></div>
 ${others.length?`<label>Сравнить с фото<select id="skOther"><option value="">Выбери дату</option>${others.map(t=>'<option value="'+t.id+'">'+date(t)+'</option>').join('')}</select></label><div hidden id="skSlider"><small>Слева — выбранное фото, справа — открытое</small><input type="range" min="0" max="100" value="50" aria-label="Граница сравнения" id="skRange"></div>`:''}
 <p id="skWarn"></p><div class="skTiles" id="skMetrics"></div>
 <p class="skFine">Контраст показывает, как сильно меняется яркость соседних пикселей. Цвет — доля разницы красного и зелёного каналов в суммарной интенсивности цвета. Это свойства фото, а не баллы здоровья кожи. На них влияют свет, мимика и фокус.</p>
 <div class="skPair"><button class="skGold" id="skKeep">${saved?'Удалить фото':'Сохранить'}</button><button id="skBack">${saved?'Назад':'Отменить'}</button></div><p role="status" id="skInfo"></p>`);
 function update(t){
 const warning=[...r.warnings];
 if(t&&(Math.abs(t.light-r.light)>14||Math.abs(Math.log((t.sharp+.1)/(r.sharp+.1)))>.5||t.warnings.length))warning.push('Свет или резкость различаются. Сравнение может быть неточным.');
 el('skWarn').textContent=warning.join(' ')||(t?'Изменения рассчитаны относительно выбранного снимка.':'Рамками отмечены области анализа.');
 el('skMetrics').innerHTML=['Контраст под глазами','Контраст на щеках','Цвет щёк, %','Яркость щёк из 255'].map((name,i)=>{
 const n=r.metrics[i],diff=t?+(n-t.metrics[i]).toFixed(1):0;
 return '<div>'+name+'<b>'+n.toFixed(1)+(t?' ('+(diff>0?'+':'')+diff+')':'')+'</b></div>'}).join('');
 }
 update();
 if(others.length){
 const range=el('skRange'),before=el('skBefore');
 range.oninput=()=>before.style.clipPath='inset(0 '+(100-range.value)+'% 0 0)';
 el('skOther').onchange=ev=>{const t=others.find(o=>o.id===+ev.target.value);before.hidden=el('skSlider').hidden=!t;el('skZones').style.display=t?'none':'';if(t){before.src=t.photo;range.value=50;range.oninput()}update(t)};
 }
 el('skBack').onclick=home;
 el('skKeep').onclick=async ev=>{
 if(saved&&!confirm('Удалить этот снимок и его показатели из дневника?'))return;
 ev.target.disabled=true;
 try{await database(saved?'delete':'put',saved?r.id:r);rows=await database('getAll');rows.reverse();if(!modal.open)return;if(saved)home();else{result(r,true);el('skInfo').textContent='Сохранено на устройстве.'}}
 catch{ev.target.disabled=false;el('skInfo').textContent='Не удалось изменить дневник. Проверь доступ к хранилищу и свободное место.'}
 };
}
el('skinStart').onclick=async()=>{
 modal.showModal();const token=++session;home();
 try{const data=await database('getAll');if(token===session){rows=data.reverse();home()}}catch{status.textContent='Хранилище недоступно. Анализ работает без сохранения.'}
};
el('skClose').onclick=()=>modal.close();
modal.onclose=()=>{session++;rows=[];view.replaceChildren();history.replaceChildren();status.textContent='';el('skPick').hidden=false};
for(const [button,input] of [['skCamera','skShot'],['skAlbum','skFile']]){
 el(button).onclick=()=>el(input).click();
 el(input).onchange=async e=>{
 const file=e.target.files[0];if(!file)return;e.target.value='';
 const token=++session;page('<h3>Обрабатываю фото на устройстве…</h3>');history.replaceChildren();el('skPick').hidden=true;
 try{const r=await scan(file);if(session===token)result(r,false)}
 catch(err){if(session===token){home();status.textContent=err.friendly?err.message:'Модель не запустилась. Открой приложение с интернетом для первой загрузки и повтори попытку.';status.scrollIntoView({block:'center'})}}
 finally{if(session===token)el('skPick').hidden=false}
 };
}
})();
