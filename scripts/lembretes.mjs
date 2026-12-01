// Robô de lembretes do Minhas Finanças.
// Roda no GitHub Actions (veja .github/workflows/lembretes.yml) às 9h, 14h e 20h (horário de Brasília).
//  - 9h:  avisa o que vence AMANHÃ e o que vence HOJE
//  - 14h e 20h: lembra de novo o que vence HOJE e ainda não foi marcado como pago
// Só avisa contas que ainda NÃO foram marcadas como pagas no app.
// A chave de acesso ao Firebase fica no segredo FIREBASE_SERVICE_ACCOUNT do GitHub (nunca no código).

const TZ = 'America/Sao_Paulo';
const pad2 = n => String(n).padStart(2, '0');
const madd = (k, n) => { const [y, m] = k.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1); };
const mdiff = (a, b) => { const [ya, ma] = a.split('-').map(Number), [yb, mb] = b.split('-').map(Number); return (yb - ya) * 12 + (mb - ma); };
const lastDay = k => { const [y, m] = k.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const addDays = (d, n) => { const [y, m, dd] = d.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1, dd + n)); return x.toISOString().slice(0, 10); };
const brl = v => (v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const todayBR = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

// Contas que vencem num dia (mesma regra do app): fixas, variáveis e faturas dos cartões.
export function billsDueOn(data, day) {
  const M = day.slice(0, 7), out = [];
  const fixedValue = (f, k) => (f.values && f.values[k] != null) ? f.values[k] : f.value;
  for (const f of data.fixed || []) {
    if (f.start && mdiff(f.start, M) < 0) continue;
    if (f.end && mdiff(M, f.end) < 0) continue;
    const due = M + '-' + pad2(Math.min(f.day || 1, lastDay(M)));
    if (due === day) out.push({ who: f.payer || 'p1', desc: f.desc, value: fixedValue(f, M), paid: !!(f.paid && f.paid[M]) });
  }
  for (const v of data.variable || []) {
    const due = v.due || v.date;
    if (due === day) out.push({ who: v.payer || 'p1', desc: v.desc, value: v.value, paid: !!v.paid });
  }
  const fat = {};
  for (const p of data.purchases || []) {
    const i = mdiff(p.first, M);
    if (i < 0 || i >= p.n) continue;
    const k = p.card + '|' + p.owner;
    (fat[k] = fat[k] || { card: p.card, who: p.owner || 'p1', value: 0 }).value += p.inst;
  }
  for (const x of Object.values(fat)) {
    const dueDay = (data.cardInfo && data.cardInfo[x.card] && data.cardInfo[x.card].due) || 10;
    const due = M + '-' + pad2(Math.min(dueDay, lastDay(M)));
    if (due === day) out.push({ who: x.who, desc: 'Fatura ' + x.card, value: Math.round(x.value * 100) / 100, paid: !!(data.cardPaid && data.cardPaid[M + '|' + x.card + '|' + x.who]) });
  }
  return out.filter(b => !b.paid);
}

const lista = bills => bills.map(b => `${b.desc} ${brl(b.value)}`).join(' · ');

// Monta as notificações de um aparelho para o horário (slot) atual.
export function messagesFor(data, device, today, slot) {
  if (slot === 'teste') return [{ title: 'Notificações funcionando ✓', body: 'Os lembretes de vencimento vão chegar neste aparelho.', tag: 'mf-teste' }];
  const mine = b => device.scope === 'all' || b.who === (device.who || 'p1');
  const hoje = billsDueOn(data, today).filter(mine);
  const amanha = billsDueOn(data, addDays(today, 1)).filter(mine);
  const msgs = [];
  if (hoje.length) {
    const total = hoje.reduce((a, b) => a + b.value, 0);
    const titulo = slot === 'manha' ? `Vence hoje: ${hoje.length} conta${hoje.length > 1 ? 's' : ''}` : `Lembrete: ${hoje.length > 1 ? 'contas vencem' : 'conta vence'} hoje`;
    msgs.push({ title: `${titulo} (${brl(total)})`, body: lista(hoje) + '\nJá pagou? Toque e marque como pago.', tag: 'mf-hoje' });
  }
  if (slot === 'manha' && amanha.length) {
    msgs.push({ title: `Amanhã vence${amanha.length > 1 ? 'm' : ''}: ${amanha.length} conta${amanha.length > 1 ? 's' : ''}`, body: lista(amanha), tag: 'mf-amanha' });
  }
  return msgs;
}

async function main() {
  const slot = (process.env.SLOT || 'manha').trim();
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!sa) throw new Error('Falta o segredo FIREBASE_SERVICE_ACCOUNT no GitHub.');
  const { initializeApp, cert } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getMessaging } = await import('firebase-admin/messaging');
  initializeApp({ credential: cert(JSON.parse(sa)) });
  const fs = getFirestore(), casa = fs.doc('casas/principal');
  const col = async name => (await casa.collection(name).get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const cfg = (await casa.get()).data() || {};
  const data = {
    fixed: await col('fixed'), variable: await col('variable'), purchases: await col('purchases'),
    cardInfo: cfg.cardInfo || {},
    cardPaid: Object.fromEntries((await col('cardPaid')).map(d => [d.k, d.at])),
  };
  const devices = await col('devices');
  const today = todayBR();
  console.log(`Horário: ${slot} · hoje: ${today} · aparelhos: ${devices.length}`);
  const messaging = getMessaging();
  let enviados = 0;
  for (const dev of devices) {
    const msgs = messagesFor(data, dev, today, slot);
    for (const m of msgs) {
      try {
        await messaging.send({ token: dev.token, data: { title: m.title, body: m.body, tag: m.tag, url: './?ver=contas' }, webpush: { headers: { Urgency: 'high', TTL: '21600' } } });
        enviados++;
      } catch (e) {
        const code = e.code || e.errorInfo?.code || '';
        console.warn(`Falha para ${dev.email || dev.id}: ${code}`);
        if (/registration-token-not-registered|invalid-registration-token/.test(code)) {
          await casa.collection('devices').doc(dev.id).delete(); // aparelho desinstalou ou desativou
          console.log('Aparelho removido da lista.');
        }
      }
    }
  }
  console.log(`Notificações enviadas: ${enviados}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(e); process.exit(1); });
}
