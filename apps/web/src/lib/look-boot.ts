// Server-safe (no 'use client'): used by the root layout. Keep in step with lib/appearance.ts applyLook().
/** Inline in <head>: paints the last look before the first frame (no flash of the default colours). */
export const LOOK_BOOT_SCRIPT = `try{var l=JSON.parse(localStorage.getItem('tos-look')||'null'),r=document.documentElement;if(l){var d=l.mode==='system'?matchMedia('(prefers-color-scheme: dark)').matches:l.dark;if(d)r.classList.add('dark');r.style.setProperty('--fs',{sm:.9,md:1,lg:1.15}[l.fontScale]||1);if(l.vars&&l.dark===d)for(var k in l.vars)r.style.setProperty(k,l.vars[k])}else if(localStorage.getItem('tos-theme')==='dark')r.classList.add('dark')}catch(e){}`;

