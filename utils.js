export function log(line) {
const el = document.getElementById('log');
const p = document.createElement('div');
p.textContent = `[${new Date().toLocaleTimeString()}] ${line}`;
el.appendChild(p);
el.scrollTop = el.scrollHeight;
}


export function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }


export function msToHMS(ms) {
const s = Math.round(ms / 1000);
const m = Math.floor(s / 60);
const r = s % 60;
return `${m}:${String(r).padStart(2, '0')}`;
}