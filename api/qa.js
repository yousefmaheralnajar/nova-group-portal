// AI quality check of a submitted appointment.
//
// POST /api/qa { id, force? }   (Authorization: Bearer <user access token>)
//   Agents may run it for their own pending appointment once per submission (it runs
//   automatically after they submit). Admins may run it again on any appointment (force).
//
// Claude reads the call transcript (made in the agent's browser) next to the form, checks it
// against the admin's rules (Settings), and its decision is applied straight away:
// pass → approved, fail → disapproved with the reason. Admins can override either way.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { serviceClient, settings, send, readBody, reason, requireUser } from './_lib.js';

const MODEL = process.env.QA_MODEL || 'claude-opus-5-5';

const Report = z.object({
  verdict: z.enum(['pass', 'fail']).describe('pass only if every rule is clearly met'),
  score: z.number().describe('0-100 overall quality of the appointment'),
  summary: z.string().describe('2-3 sentences for the admin: what happened on the call and why this verdict'),
  reason_for_agent: z.string().describe('1-2 plain sentences shown to the agent. For a fail: what is wrong and what to fix. For a pass: a short confirmation.'),
  rules: z.array(z.object({
    rule: z.string().describe('the rule, shortened to a few words'),
    met: z.enum(['yes', 'no', 'unclear']),
    evidence: z.string().describe('a short quote from the transcript, or what is missing'),
  })),
  details: z.array(z.object({
    field: z.enum(['lead name', 'date', 'time', 'address', 'appointment type', 'phone', 'email', 'state']),
    form_value: z.string(),
    call_value: z.string().describe('what the call says, or "not mentioned"'),
    matches: z.enum(['yes', 'no', 'unclear']),
  })),
  red_flags: z.array(z.string()).describe('anything an admin should look at; empty if none'),
  transcript_quality: z.enum(['good', 'fair', 'poor']),
});

const SYSTEM = `You are the quality-assurance reviewer for Nova Group, a company whose agents phone leads and book appointments for them.
For each submitted appointment you get the details the agent typed into the submission form and a transcript of the call. Decide whether the appointment meets the company's rules.

About the transcript:
- It was made automatically by speech recognition, so expect misheard words, especially names, street names and numbers (a ZIP code may come out as words or nonsense).
- It has no speaker labels. Work out who is speaking (agent or lead) from context.
- Judge what was actually agreed, not the spelling. Do not fail an appointment only because the transcript garbled a detail that is otherwise consistent. Fail when the call clearly contradicts the form, a rule is clearly not met, or the call is too unclear to show that the rules were met.

Verdict: "pass" only if every rule is met (each rule "yes"). If any rule is "no", the verdict is "fail". If a rule is "unclear" because the call doesn't show it, the verdict is "fail" and the reason says what was missing.
Write the reason for the agent in plain, respectful language they can act on. Quote the transcript briefly as evidence.`;

function userPrompt(a, rules) {
  const form = {
    'lead name': a.lead_name, phone: a.phone, email: a.email, state: a.state, zip: a.zip,
    address: a.address, date: a.appt_date, time: String(a.appt_time || '').slice(0, 5) + ' (24-hour)',
    'appointment type': a.appt_type, campaign: a.campaign,
  };
  const submitted = new Date(a.created_at || Date.now());
  return `<rules>\n${rules.trim()}\n</rules>\n\n` +
    `<submission_form submitted_on="${submitted.toDateString()}">\n${Object.entries(form).map(([k, v]) => `${k}: ${v ?? ''}`).join('\n')}\n</submission_form>\n\n` +
    `<call_transcript length_seconds="${a.recording_seconds ?? 'unknown'}">\n${a.transcript.trim()}\n</call_transcript>\n\n` +
    'Review this appointment against the rules and fill in the report.';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(res, 405, { error: 'Method not allowed' }); }
  const sb = serviceClient();
  if (!sb) return send(res, 500, { error: settings().serverProblems.join(' ') });
  let claimed = null;
  try {
    const me = await requireUser(req, res, sb); if (!me) return;
    const b = readBody(req);
    const id = String(b.id || '');
    const admin = me.role === 'admin';
    const force = admin && b.force === true;

    const { data: a, error } = await sb.from('appointments').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!a || (!admin && a.agent_id !== me.id)) return send(res, 404, { error: 'Appointment not found.' });
    if (!a.transcript || !a.transcript.trim()) return send(res, 400, { error: 'This appointment has no call transcript to check.' });
    if (!force && a.status !== 'pending') return send(res, 409, { error: 'This appointment was already reviewed.' });

    const { data: cfg } = await sb.from('settings').select('qa_enabled, qa_criteria').eq('id', 1).maybeSingle();
    if (cfg && cfg.qa_enabled === false) {
      await sb.from('appointments').update({ qa_status: 'skipped', qa_error: 'AI check is turned off' }).eq('id', id).eq('rev', a.rev);
      return send(res, 200, { skipped: true, message: 'The AI check is turned off, so an admin will review this appointment.' });
    }
    if (!process.env.ANTHROPIC_API_KEY) {
      await sb.from('appointments').update({ qa_status: 'skipped', qa_error: 'AI check isn’t set up (ANTHROPIC_API_KEY missing in Vercel)' }).eq('id', id).eq('rev', a.rev);
      return send(res, 200, { skipped: true, message: 'The AI check isn’t set up yet, so an admin will review this appointment.' });
    }

    // Claim the check so it runs once per submission, even if the page asks twice.
    // (a check "running" for over 5 minutes is treated as stopped and may run again)
    const startedAt = new Date().toISOString();
    const { data: got, error: ce } = await sb.rpc('qa_claim', { p_id: id, p_rev: a.rev, p_force: force, p_started: startedAt });
    if (ce) throw ce;
    if (got !== true) {
      return send(res, 409, { error: a.qa_status === 'running' ? 'The AI check is already running for this appointment.' : 'The AI check already ran for this submission. An admin can run it again.' });
    }
    claimed = { id, rev: a.rev };

    const client = new Anthropic({ timeout: 240_000, maxRetries: 1 });
    const response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',                       // if this model declines, Anthropic retries on its recommended fallback model
      output_config: { effort: 'medium', format: betaZodOutputFormat(Report) },
      system: SYSTEM,
      messages: [{ role: 'user', content: userPrompt(a, cfg?.qa_criteria || '') }],
    });

    if (response.stop_reason === 'refusal') throw new QaError('The AI declined to review this call. Please review it yourself.');
    if (response.stop_reason === 'max_tokens') throw new QaError('The AI’s report was cut off. Try running the check again.');
    const r = response.parsed_output;
    if (!r) throw new QaError('The AI’s report couldn’t be read. Try running the check again.');

    const pass = r.verdict === 'pass';
    const score = Math.max(0, Math.min(100, Math.round(Number(r.score) || 0)));
    const agentReason = String(r.reason_for_agent || '').trim() || (pass ? 'Approved by the AI check.' : 'The AI check found a problem with this appointment.');
    const report = { ...r, score, model: response.model, checked_at: new Date().toISOString() };
    const update = {
      status: pass ? 'approved' : 'rejected',
      admin_comment: pass ? '' : (agentReason.length >= 3 ? agentReason : 'Did not pass the AI check.'),
      reviewed_by: null, reviewed_at: new Date().toISOString(), decided_by: 'ai',
      qa_status: 'done', qa_verdict: r.verdict, qa_score: score, qa_report: report, qa_rev: a.rev,
      qa_at: new Date().toISOString(), qa_error: null,
    };
    if (!pass) update.outcome = null;
    // Only apply it if the agent didn't edit the appointment while the check ran.
    const { data: done, error: ue } = await sb.from('appointments').update(update)
      .eq('id', id).eq('rev', a.rev).eq('qa_status', 'running').eq('qa_at', startedAt).select('id');
    if (ue) throw ue;
    claimed = null;
    if (!done || !done.length) return send(res, 409, { error: 'The appointment changed while it was being checked. The newer version will be checked instead.' });
    return send(res, 200, { verdict: r.verdict, status: update.status, reason: agentReason, score });
  } catch (e) {
    console.error(e);
    const msg = e instanceof QaError ? e.message : aiError(e);
    if (claimed) {
      await sb.from('appointments').update({ qa_status: 'error', qa_error: msg })
        .eq('id', claimed.id).eq('rev', claimed.rev).eq('qa_status', 'running').then(() => {}, () => {});
    }
    return send(res, e instanceof QaError ? 502 : 500, { error: msg });
  }
}

class QaError extends Error {}

function aiError(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'The AI check can’t sign in: ANTHROPIC_API_KEY in Vercel was rejected. Create a new key and update it.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'The Anthropic account isn’t allowed to use this model. Check the account in the Claude Console.';
  if (e instanceof Anthropic.RateLimitError) return 'The AI check is busy (rate limit). Try again in a minute.';
  if (e instanceof Anthropic.BadRequestError && /credit|billing|balance/i.test(String(e.message))) return 'The Anthropic account has no credit left. Add credit in the Claude Console, then run the check again.';
  if (e instanceof Anthropic.APIConnectionTimeoutError) return 'The AI check took too long. Try again.';
  if (e instanceof Anthropic.APIConnectionError) return 'Couldn’t reach the AI service. Try again.';
  if (e instanceof Anthropic.APIError) return `The AI check failed (${e.status ?? 'error'}). Try again.`;
  return reason(e);
}
