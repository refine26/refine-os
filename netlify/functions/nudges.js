// Scheduled (see netlify.toml): re-engagement nudges.
// Emails clients whose pass expires within 14 days, or who are down to their last session,
// at most once every 21 days per pass. Needs env: SUPABASE_URL, SUPABASE_SERVICE_ROLE,
// RESEND_API_KEY, EMAIL_FROM. (APP_URL, LOGO_URL optional.)
const { recipientAllowed, isDryRun, policyProbe, redactEmail } = require('../lib/email-region');
const SB=process.env.SUPABASE_URL, KEY=process.env.SUPABASE_SERVICE_ROLE;
const RESEND=process.env.RESEND_API_KEY, FROM=process.env.EMAIL_FROM;
const SITE=process.env.APP_URL||'', LOGO=process.env.LOGO_URL||(SITE?SITE.replace(/\/$/,'')+'/logo.png':'');

async function sb(path,opts={}){const r=await fetch(`${SB}/rest/v1/${path}`,{...opts,headers:{apikey:KEY,Authorization:`Bearer ${KEY}`,'Content-Type':'application/json',Prefer:opts.prefer||'return=representation',...(opts.headers||{})}});const t=await r.text();let d;try{d=t?JSON.parse(t):null;}catch{d=t;}if(!r.ok)throw new Error(r.status+' '+t);return d;}
async function sendEmail(to,subject,html){if(!RESEND||!FROM)return;await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+RESEND,'Content-Type':'application/json'},body:JSON.stringify({from:FROM,to:[to],subject,html})}).catch(()=>{});}
function esc(s){return String(s||'').replace(/[<>&]/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;'}[c]));}
function email(name,reason,cta){
  const logo=LOGO?`<img src="${LOGO}" height="48" style="height:48px">`:`<span style="color:#fff;font-size:22px;font-weight:800">REFINE<span style="color:#2F6BFF">.</span></span>`;
  const btn=SITE?`<p><a href="${SITE}" style="display:inline-block;background:#2F6BFF;color:#fff;text-decoration:none;font-weight:700;padding:11px 22px;border-radius:8px">${cta}</a></p>`:'';
  return `<!doctype html><html><body style="margin:0;background:#EEF1F6"><table width="100%" cellpadding="0" cellspacing="0" style="background:#EEF1F6;padding:24px 12px"><tr><td align="center"><table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:16px;overflow:hidden">
    <tr><td style="background:#0A0B0D;padding:22px 28px">${logo}</td></tr>
    <tr><td style="padding:28px;font-family:Arial,sans-serif;color:#1A1F2B;font-size:15px;line-height:1.6">
      <p>Hi ${esc(name)||'there'},</p><p>${reason}</p>${btn}
      <p>See you on the pitch,<br><strong>Refine Soccer Training</strong></p></td></tr>
  </table></td></tr></table></body></html>`;
}

exports.handler=async(event)=>{
  const dry=isDryRun(event);
  // Pre-launch safety: no client emails until you set EMAILS_LIVE=true in Netlify.
  // dry_run inspects region decisions without sending or writing last_nudge, even when flags are off.
  if(!dry && process.env.EMAILS_LIVE!=='true')return{statusCode:200,body:JSON.stringify({ok:false,reason:'paused_prelaunch'})};
  // Scheduled re-engagement (expiring / last-credit passes) stays off unless NUDGES_LIVE=true.
  // EMAILS_LIVE alone would mail every qualifying pass holder (KC + SD) on the daily cron.
  if(!dry && process.env.NUDGES_LIVE!=='true')return{statusCode:200,body:JSON.stringify({ok:false,reason:'paused_nudges'})};
  if(!SB||!KEY)return{statusCode:200,body:JSON.stringify({ok:false,reason:'not_configured'})};
  const today=new Date(); const todayStr=today.toISOString().slice(0,10);
  const in14=new Date(Date.now()+14*864e5), cutoff=new Date(Date.now()-21*864e5).toISOString().slice(0,10);
  let sent=0, would=0, skipped=0; const reasons={}; const samples={allowed:[], skipped:[]};
  try{
    const passes=await sb(`passes?credits_remaining=gt.0&select=id,name,email,purchase_option,credits_remaining,weekly,expiration,last_nudge`);
    for(const p of (passes||[])){
      if(!p.email||p.weekly)continue;
      if(p.last_nudge && p.last_nudge>cutoff)continue; // nudged recently
      let reason=null;
      const exp=p.expiration&&!/never/i.test(p.expiration)?Date.parse(p.expiration):NaN;
      if(!isNaN(exp)&&exp>=Date.now()&&exp<=in14.getTime()){
        reason=`Your <strong>${esc(p.purchase_option)}</strong> expires on <strong>${esc(p.expiration)}</strong> and you still have <strong>${p.credits_remaining}</strong> session${p.credits_remaining>1?'s':''} left. Book now so you don't lose them!`;
      } else if(p.credits_remaining<=1){
        reason=`You're down to your last session on your <strong>${esc(p.purchase_option)}</strong>. Ready to re-up and keep your momentum going?`;
      }
      if(reason){
        const gate=await recipientAllowed(p.email, process.env);
        if(!gate.allow){
          skipped++; reasons[gate.reason]=(reasons[gate.reason]||0)+1;
          if(samples.skipped.length<3) samples.skipped.push({email:redactEmail(p.email), reason:gate.reason});
          continue;
        }
        if(dry){
          would++; reasons[gate.reason]=(reasons[gate.reason]||0)+1;
          if(samples.allowed.length<3) samples.allowed.push({email:redactEmail(p.email), reason:gate.reason});
          continue;
        }
        await sendEmail(p.email,'Don’t miss out — your Refine sessions',email(p.name,reason,'Book / Renew'));
        await sb(`passes?id=eq.${p.id}`,{method:'PATCH',prefer:'return=minimal',body:JSON.stringify({last_nudge:todayStr})});
        sent++;
      }
    }
    return{statusCode:200,body:JSON.stringify({ok:true,dry_run:dry,sent,would_send:would,skipped_region:skipped,reasons,samples,region:policyProbe(process.env)})};
  }catch(e){return{statusCode:500,body:JSON.stringify({ok:false,error:String(e)})};}
};
