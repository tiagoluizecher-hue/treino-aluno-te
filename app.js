"use strict";

/* TE Interativo
   - Sem config do Supabase: MODO DEMONSTRAÇÃO local (localStorage).
   - Com config: aluno via RPCs seguras; Tiago via Supabase Auth + RLS admin.
   A chave usada no navegador é somente a publicável/anon. Nunca service_role. */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() :
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0, v = c === "x" ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  }));
const fmtTime = (seconds) => {
  seconds = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
};
const fmtDate = (iso) => iso ? new Date(iso).toLocaleString("pt-BR", {
  day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit"
}) : "—";
const num = (v, fallback = null) => {
  if (v === "" || v === null || v === undefined) return fallback;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : fallback;
};

/* LOAD-START — Regra do Tiago (02/01/2027): o campo carga fica sempre
   em branco até ele ou o aluno preencherem a primeira vez. Na troca de
   treino, exercício que continua mantém a última carga registrada (ou a
   prescrita/ajustada por ele no treino novo); exercício novo, em branco.
   Prioridade: carga prescrita no treino atual > última carga usada pelo
   aluno naquele exercício (last_load_kg, vinda do histórico, mesmo de
   microciclo anterior) > branco. Nunca inventar valor. */
function teInitialLoadKg(ex) {
  const prescribed = num(ex?.prescribed_load_kg);
  if (prescribed !== null) return prescribed;
  const last = num(ex?.last_load_kg);
  if (last !== null) return last;
  return "";
}
/* Última carga usada por exercício (demonstração local; no backend quem
   calcula é a RPC student_get_portal). setLogs: [{workout_exercise_id,
   load_kg, completed_at}]; weExercise: {workout_exercise_id: exercise_id}. */
function teLastLoadByExercise(setLogs, weExercise) {
  const best = {};
  for (const log of setLogs || []) {
    const load = num(log?.load_kg);
    const exerciseId = weExercise?.[log?.workout_exercise_id];
    if (load === null || !exerciseId) continue;
    const when = String(log.completed_at || "");
    if (!best[exerciseId] || when >= best[exerciseId].when) {
      best[exerciseId] = {when, load};
    }
  }
  return Object.fromEntries(Object.entries(best).map(([k, v]) => [k, v.load]));
}
/* LOAD-END */

/* PRESC-START — Editor Prescrever do painel (02/01/2027, sem IA, custo
   zero): rascunho em cards arrastáveis, trocar por equivalentes, editar
   dose e só salvar no "Aprovar e salvar". Regras do Tiago: carga em
   branco até ele/aluno preencherem; exercício que continua mantém a
   última carga; trocar/adicionar NÃO copia a carga do substituído —
   entra a última carga daquele exercício para o aluno, ou branco.
   Principais nascem com 3 séries, mobilidade com 2. */
function tePrescNorm(v) {
  return String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toUpperCase().trim();
}
function tePrescIsMobility(ex) {
  return tePrescNorm(ex?.muscle_group).includes("MOBILIDADE");
}
function tePrescDefaultSets(ex) { return tePrescIsMobility(ex) ? 2 : 3; }
function tePrescNewItem(ex, lastLoad) {
  const last = num(lastLoad);
  return {
    key: `novo-${ex.id}-${Math.random().toString(36).slice(2, 8)}`,
    weId: null, exercise_id: ex.id,
    sets: tePrescDefaultSets(ex), reps: "8-12",
    load: last === null ? "" : last, lastLoad: last,
    rest_seconds: 90, notes: "", biset_group: ""
  };
}
function tePrescSwapItem(item, ex, lastLoad) {
  const last = num(lastLoad);
  return {...item, exercise_id: ex.id,
    load: last === null ? "" : last, lastLoad: last};
}
function tePrescMove(items, from, to) {
  const out = [...(items || [])];
  if (from < 0 || from >= out.length) return out;
  const target = Math.max(0, Math.min(out.length - 1, to));
  const [moved] = out.splice(from, 1);
  out.splice(target, 0, moved);
  return out;
}
/* Grupos (bi-set/tri-set/grupo, 02/01/2027): exercícios consecutivos
   com o mesmo biset_group (2+ = um bloco unido; 2 = BI-SET, 3 =
   TRI-SET, 4+ = GRUPO). Sem descanso entre os exercícios do bloco: o
   descanso único do bloco é o rest_seconds do ÚLTIMO exercício dele
   (editável no rodapé do bloco); os demais gravam rest_seconds 0 ao
   aprovar. Exercício sozinho com grupo não é bloco. */
function teGroupLabel(size) {
  if (size === 2) return "BI-SET";
  if (size === 3) return "TRI-SET";
  return "GRUPO";
}
function teExerciseBlocks(items) {
  const list = Array.isArray(items) ? items : [];
  const units = [];
  let i = 0;
  while (i < list.length) {
    const group = list[i]?.biset_group;
    if (group !== null && group !== undefined &&
        String(group).trim() !== "") {
      let j = i + 1;
      while (j < list.length &&
             String(list[j]?.biset_group ?? "") === String(group)) j++;
      if (j - i >= 2) {
        units.push({type: "group", start: i, end: j, size: j - i,
          items: list.slice(i, j), group, label: teGroupLabel(j - i),
          restSeconds: Math.max(0, Number(list[j - 1].rest_seconds) || 0)});
        i = j;
        continue;
      }
    }
    units.push({type: "single", start: i, end: i + 1, size: 1,
      items: [list[i]], group: null, label: null,
      restSeconds: Math.max(0, Number(list[i]?.rest_seconds) || 0)});
    i++;
  }
  return units;
}
/* Normaliza o rascunho: grupos renumerados 1,2,3… na ordem, grupo
   sozinho desfeito e descanso só no último exercício de cada bloco
   (os outros 0). É o formato que aprovar grava em workout_exercises. */
function tePrescNormalizeGroups(items) {
  const out = [];
  let nextGroup = 1;
  for (const unit of teExerciseBlocks(items)) {
    if (unit.type === "group") {
      const rest = unit.items[unit.size - 1].rest_seconds;
      unit.items.forEach((it, k) => out.push({...it,
        biset_group: nextGroup,
        rest_seconds: k === unit.size - 1 ? rest : 0}));
      nextGroup++;
    } else {
      out.push({...unit.items[0], biset_group: ""});
    }
  }
  return out;
}
function tePrescUnitAt(items, index) {
  const units = teExerciseBlocks(items);
  const unitIndex = units.findIndex((u) => index >= u.start && index < u.end);
  return {units, unitIndex, unit: units[unitIndex] || null};
}
/* Agrupa a unidade do exercício com a unidade seguinte (avulso+avulso,
   avulso entra no grupo abaixo, próximo entra no grupo, dois grupos
   se juntam). Descanso do bloco: se um dos lados já é grupo, fica o
   descanso daquele grupo; avulso+avulso fica o descanso do segundo
   (o que valia depois dele), ou o do primeiro se o segundo for 0. */
function tePrescGroupWithNext(items, index) {
  const {units, unitIndex, unit} = tePrescUnitAt(items, index);
  const next = units[unitIndex + 1];
  if (!unit || !next) return tePrescNormalizeGroups(items);
  const rest = unit.type === "group" ? unit.restSeconds
    : next.type === "group" ? next.restSeconds
    : next.restSeconds > 0 ? next.restSeconds : unit.restSeconds;
  const merged = [...unit.items, ...next.items].map((it, k, arr) => ({
    ...it, biset_group: "__grupo-novo__",
    rest_seconds: k === arr.length - 1 ? rest : it.rest_seconds}));
  return tePrescNormalizeGroups([
    ...items.slice(0, unit.start), ...merged, ...items.slice(next.end)]);
}
/* Desagrupa o bloco inteiro: cada exercício volta a avulso, com o
   descanso do bloco (ou 90s se o bloco estava sem descanso). */
function tePrescUngroup(items, index) {
  const {unit} = tePrescUnitAt(items, index);
  if (!unit || unit.type !== "group") return tePrescNormalizeGroups(items);
  const rest = unit.restSeconds > 0 ? unit.restSeconds : 90;
  const freed = unit.items.map((it) => ({...it, biset_group: "",
    rest_seconds: Number(it.rest_seconds) > 0 ? it.rest_seconds : rest}));
  return tePrescNormalizeGroups([
    ...items.slice(0, unit.start), ...freed, ...items.slice(unit.end)]);
}
/* Tira um exercício do grupo sem desfazer o resto: ele sai e fica
   logo depois do bloco (o grupo continua unido); num bi-set, tirar
   um desfaz o par e a ordem fica como está. */
function tePrescLeaveGroup(items, index) {
  const {unit} = tePrescUnitAt(items, index);
  if (!unit || unit.type !== "group") return tePrescNormalizeGroups(items);
  const rest = unit.restSeconds > 0 ? unit.restSeconds : 90;
  const leaving = {...items[index], biset_group: "",
    rest_seconds: Number(items[index].rest_seconds) > 0
      ? items[index].rest_seconds : rest};
  if (unit.size === 2) {
    const other = unit.items.find((it) => it !== items[index]);
    const freedOther = {...other, biset_group: "",
      rest_seconds: Number(other.rest_seconds) > 0
        ? other.rest_seconds : rest};
    const pair = index === unit.start
      ? [leaving, freedOther] : [freedOther, leaving];
    return tePrescNormalizeGroups([
      ...items.slice(0, unit.start), ...pair, ...items.slice(unit.end)]);
  }
  const remaining = unit.items.filter((_, k) => unit.start + k !== index)
    .map((it, k, arr) => ({...it,
      rest_seconds: k === arr.length - 1 ? unit.restSeconds
        : it.rest_seconds}));
  return tePrescNormalizeGroups([
    ...items.slice(0, unit.start), ...remaining, leaving,
    ...items.slice(unit.end)]);
}
/* Remove um exercício do rascunho: se era o último do bloco, o novo
   último herda o descanso do bloco; se sobrar um só, ele desagrupa. */
function tePrescRemoveItem(items, index) {
  const {unit} = tePrescUnitAt(items, index);
  if (!unit) return tePrescNormalizeGroups(items);
  let rest = unit.items.map((it) => ({...it}));
  rest.splice(index - unit.start, 1);
  if (unit.type === "group" && rest.length === 1) {
    rest = [{...rest[0], biset_group: "",
      rest_seconds: Number(rest[0].rest_seconds) > 0
        ? rest[0].rest_seconds
        : unit.restSeconds > 0 ? unit.restSeconds : 90}];
  } else if (unit.type === "group" && rest.length >= 2) {
    rest[rest.length - 1] = {...rest[rest.length - 1],
      rest_seconds: unit.restSeconds};
  }
  return tePrescNormalizeGroups([
    ...items.slice(0, unit.start), ...rest, ...items.slice(unit.end)]);
}
/* Adiciona um exercício novo ao fim do grupo (descanso do bloco
   continua o mesmo, agora gravado no exercício que entrou). */
function tePrescInsertIntoGroup(items, index, newItem) {
  const {unit} = tePrescUnitAt(items, index);
  if (!unit || unit.type !== "group") {
    return tePrescNormalizeGroups([...(items || []), newItem]);
  }
  const inserted = {...newItem, biset_group: unit.group,
    rest_seconds: unit.restSeconds};
  return tePrescNormalizeGroups([
    ...items.slice(0, unit.end), inserted, ...items.slice(unit.end)]);
}
/* Reordena dentro do grupo (↑/↓ do subcard): o descanso do bloco
   fica com o bloco, não com o exercício que saiu da última posição. */
function tePrescMoveWithinGroup(items, index, dir) {
  const {unit} = tePrescUnitAt(items, index);
  if (!unit || unit.type !== "group") return tePrescNormalizeGroups(items);
  const pos = index - unit.start;
  const target = pos + dir;
  if (target < 0 || target >= unit.size)
    return tePrescNormalizeGroups(items);
  const members = unit.items.map((it) => ({...it}));
  [members[pos], members[target]] = [members[target], members[pos]];
  members[members.length - 1] = {...members[members.length - 1],
    rest_seconds: unit.restSeconds};
  return tePrescNormalizeGroups([
    ...items.slice(0, unit.start), ...members, ...items.slice(unit.end)]);
}
/* Move uma unidade inteira (card avulso ou bloco) entre as unidades:
   arrastar pela alça e ↑/↓ do avulso nunca partem um grupo. */
function tePrescMoveUnit(items, fromUnit, toUnit) {
  const units = teExerciseBlocks(items);
  if (fromUnit < 0 || fromUnit >= units.length)
    return tePrescNormalizeGroups(items);
  const target = Math.max(0, Math.min(units.length - 1, toUnit));
  const [moved] = units.splice(fromUnit, 1);
  units.splice(target, 0, moved);
  return tePrescNormalizeGroups(units.flatMap((u) => u.items));
}
/* Equivalentes: mesmo grupamento primeiro, padrão/família do nome
   (palavras em comum), com GIF antes de sem GIF. Busca livre ("buscar
   outro") filtra a biblioteca inteira pelo nome. */
function tePrescEquivalents(exercises, current, limit = 12) {
  if (!current) return [];
  const group = tePrescNorm(current.muscle_group);
  const words = new Set(tePrescNorm(current.name).split(/[^A-Z0-9]+/)
    .filter((w) => w.length > 2));
  return (exercises || [])
    .filter((e) => e.id !== current.id &&
      tePrescNorm(e.muscle_group) === group)
    .map((e) => {
      const shared = tePrescNorm(e.name).split(/[^A-Z0-9]+/)
        .filter((w) => words.has(w)).length;
      return {e, score: shared * 10 + (e.gif_url ? 3 : 0) +
        (e.video_url ? 1 : 0)};
    })
    .sort((a, b) => b.score - a.score ||
      String(a.e.name).localeCompare(String(b.e.name), "pt-BR"))
    .slice(0, limit).map((x) => x.e);
}
function tePrescSearch(exercises, query, limit = 30) {
  const tokens = tePrescNorm(query).split(/[^A-Z0-9]+/).filter(Boolean);
  const list = (exercises || []).filter((e) => {
    if (!tokens.length) return true;
    const words = tePrescNorm(`${e.name} ${e.muscle_group}`)
      .split(/[^A-Z0-9]+/).filter(Boolean);
    return tokens.every((token) => words.some((word) =>
      word.startsWith(token) || token.startsWith(word)));
  });
  return list.slice(0, limit);
}
function tePrescValidate(items) {
  const errors = [];
  (items || []).forEach((it, i) => {
    const n = i + 1;
    if (!it.exercise_id) errors.push(`Exercício ${n}: sem exercício.`);
    const sets = parseInt(it.sets, 10);
    if (!Number.isInteger(sets) || sets < 1 || sets > 20)
      errors.push(`Exercício ${n}: séries entre 1 e 20.`);
    if (!String(it.reps || "").trim() || String(it.reps).trim().length > 40)
      errors.push(`Exercício ${n}: repetições obrigatórias (até 40 caracteres).`);
    const load = num(it.load);
    if (String(it.load ?? "").trim() !== "" && (load === null || load < 0))
      errors.push(`Exercício ${n}: carga inválida (deixe em branco ou um número ≥ 0).`);
    const rest = parseInt(it.rest_seconds, 10);
    if (!Number.isInteger(rest) || rest < 0 || rest > 3600)
      errors.push(`Exercício ${n}: descanso entre 0 e 3600 segundos.`);
    if (String(it.biset_group ?? "").trim() !== "") {
      const g = parseInt(it.biset_group, 10);
      if (!Number.isInteger(g) || g < 1)
        errors.push(`Exercício ${n}: bloco deve ser número a partir de 1 ou vazio.`);
    }
  });
  /* Grupo precisa de 2+ exercícios seguidos; sozinho não é bloco. */
  teExerciseBlocks(items).forEach((unit) => {
    if (unit.type === "single" &&
        String(unit.items[0]?.biset_group ?? "").trim() !== "")
      errors.push(`Exercício ${unit.start + 1}: grupo com um exercício só — agrupe com o vizinho ou desagrupe.`);
  });
  return errors;
}
function tePrescRow(it, workoutId, index) {
  return {
    workout_id: workoutId, exercise_id: it.exercise_id,
    sets: parseInt(it.sets, 10), reps: String(it.reps).trim(),
    prescribed_load_kg: String(it.load ?? "").trim() === "" ? null : num(it.load),
    rest_seconds: parseInt(it.rest_seconds, 10),
    sort_order: index + 1,
    notes: String(it.notes || "").trim() || null,
    biset_group: String(it.biset_group ?? "").trim() === ""
      ? null : parseInt(it.biset_group, 10)
  };
}
/* PRESC-END */

const CONFIG = window.TE_CONFIG || {};
const BACKEND = Boolean(CONFIG.supabaseUrl && CONFIG.supabaseAnonKey && window.supabase);
/* Link de recuperação/convite do Supabase Auth: os tokens chegam no hash
   (#access_token=...&type=recovery) e o supabase-js limpa esse hash ao
   criar a sessão. Por isso os parâmetros são capturados ANTES de criar o
   cliente; sem isso a tela de definir nova senha nunca aparece e a senha
   nunca é gravada. Erros (link expirado) também vêm no hash/query. */
const AUTH_PARAMS = (() => {
  const params = new URLSearchParams(location.search.replace(/^\?/, ""));
  const hash = location.hash.replace(/^#/, "");
  if (hash.includes("=")) {
    new URLSearchParams(hash).forEach((v, k) => params.set(k, v));
  }
  return params;
})();
const AUTH_LINK_TYPE = AUTH_PARAMS.get("type");
const AUTH_LINK_ERROR = AUTH_PARAMS.get("error_description") || AUTH_PARAMS.get("error") || "";
const IS_PASSWORD_LINK = ["recovery", "invite"].includes(AUTH_LINK_TYPE) ||
  Boolean(AUTH_LINK_ERROR && (AUTH_PARAMS.get("error_code") || AUTH_LINK_TYPE));
/* persistSession/autoRefreshToken explícitos: a sessão do admin fica
   guardada no aparelho (localStorage), inclusive abrindo o PWA instalado
   em standalone direto no atalho #/admin — sem pedir login a cada abertura. */
const sb = BACKEND ? window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseAnonKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
}) : null;
const DEMO_CODE = "TE-DEMO";
const DEMO_KEY = "te_interativo_demo_v1";
const CURRENT_KEY = "te_interativo_current_session_v1";
/* Sem alternância Lista/Cartões (decisão do Tiago em 25/12/2026):
   o treino do aluno mostra sempre os cards inteiros, com tudo do
   exercício visível, sem precisar abrir detalhes. */

const SEED_EXERCISES = [
  ["20000000-0000-4000-8000-000000000001","SUPINO RETO (BARRA)","PEITO","assets/gifs/supino-reto.gif","https://www.youtube.com/shorts/UHa9U-O09_U"],
  ["20000000-0000-4000-8000-000000000002","SUPINO INCLINADO (HALTERES)","PEITO","assets/gifs/supino-inclinado-halter.gif","https://www.youtube.com/shorts/ZaNyRjpoki8"],
  ["20000000-0000-4000-8000-000000000003","ELEVAÇÃO LATERAL","OMBROS","assets/gifs/elevacao-lateral-halter.gif","https://youtube.com/shorts/ot9nwSC1JnA?si=4mM5oSBdFPO_t1Vu"],
  ["20000000-0000-4000-8000-000000000004","TRÍCEPS CORDA","TRICEPS","assets/gifs/triceps-corda.gif","https://youtube.com/shorts/d_EKUj8tpmc?si=EFWovx2M5swM8Sqy"],
  ["20000000-0000-4000-8000-000000000005","PUXADA ALTA PRONADA","COSTAS","assets/gifs/puxada-alta.gif","https://youtube.com/shorts/_2MfZAj98tk"],
  ["20000000-0000-4000-8000-000000000006","REMADA BAIXA NA POLIA","COSTAS","assets/gifs/remada-baixa.gif","https://youtube.com/shorts/mBXL3eytWTg?si=0-7_vZGkn4nxoWzy"],
  ["20000000-0000-4000-8000-000000000007","ROSCA DIRETA (BARRA W)","BICEPS","assets/gifs/rosca-direta-barra-w.gif","https://www.youtube.com/shorts/dc330H9yN3Y"],
  ["20000000-0000-4000-8000-000000000008","ROSCA MARTELO","BICEPS","assets/gifs/rosca-martelo.gif","https://www.youtube.com/shorts/0rRpv6o140o"],
  ["20000000-0000-4000-8000-000000000009","AGACHAMENTO LIVRE","PERNAS","assets/gifs/agachamento-livre.gif","https://youtube.com/shorts/8V2SwkHTLek?si=dXVQ8iucXk6rqTEd"],
  ["20000000-0000-4000-8000-000000000010","LEG PRESS 45","PERNAS","assets/gifs/leg-press-45.gif","https://youtube.com/shorts/EotSw18oR9w?si=durg5jOqgYWr-wtH"],
  ["20000000-0000-4000-8000-000000000011","MESA FLEXORA","PERNAS","assets/gifs/mesa-flexora.gif","https://www.youtube.com/shorts/IXg1PQ_5gmw"],
  ["20000000-0000-4000-8000-000000000012","PANTURRILHA NO LEG 45","PANTURRILHA","assets/gifs/panturrilha-leg-45.gif",null]
].map(([id,name,muscle_group,gif_url,video_url]) => ({id,name,muscle_group,gif_url,video_url}));

const DAIANE_EXERCISES = [
  ["20000000-0000-4000-8000-000000000101","AGACHAMENTO SUMÔ","QUADRÍCEPS","assets/gifs/agachamento-sumo.gif","https://www.youtube.com/shorts/Jo1DFefVdrg"],
  ["20000000-0000-4000-8000-000000000102","CADEIRA ABDUTORA","GLÚTEOS",null,"https://youtube.com/shorts/nabhYLtz8Gg?si=uLdSZYM8tRNLBmQ0"],
  ["20000000-0000-4000-8000-000000000103","STIFF","POSTERIOR DE COXA","assets/gifs/stiff.gif","https://youtube.com/shorts/ZoUMv0gsgI8?si=ZyplMc5M4SeUoc3t"],
  ["20000000-0000-4000-8000-000000000104","PANTURRILHA EM PÉ","PANTURRILHA",null,"https://youtu.be/FURGALhnSks?si=V4AJAAOmitjmHx_d"],
  ["20000000-0000-4000-8000-000000000105","CADEIRA FLEXORA","POSTERIOR DE COXA","assets/gifs/cadeira-flexora.gif","https://youtu.be/9INkrZI0kPA?si=FlQJ4lncpPNzTBde"],
  ["20000000-0000-4000-8000-000000000106","LEG PRESS 45","QUADRÍCEPS","assets/gifs/leg-press-45.gif","https://youtube.com/shorts/EotSw18oR9w?si=durg5jOqgYWr-wtH"]
].map(([id,name,muscle_group,gif_url,video_url]) => ({id,name,muscle_group,gif_url,video_url}));

function seedDemoDb() {
  const studentId = "10000000-0000-4000-8000-000000000001";
  const daianeId = "10000000-0000-4000-8000-000000000002";
  const workouts = [
    {id:"30000000-0000-4000-8000-000000000001",student_id:studentId,name:"Treino A",title:"Peito, ombros e tríceps",microcycle:1,active:true,sort_order:1},
    {id:"30000000-0000-4000-8000-000000000002",student_id:studentId,name:"Treino B",title:"Costas e bíceps",microcycle:1,active:true,sort_order:2},
    {id:"30000000-0000-4000-8000-000000000003",student_id:studentId,name:"Treino C",title:"Pernas e panturrilha",microcycle:1,active:true,sort_order:3}
  ];
  const rows = [
    [1,1,4,"8-10",40,90],[1,2,3,"10-12",16,75],[1,3,3,"12-15",8,60],[1,4,3,"10-12",25,60],
    [2,5,4,"8-10",55,90],[2,6,3,"10-12",45,75],[2,7,3,"8-10",20,60],[2,8,3,"10-12",12,60],
    [3,9,4,"6-8",60,120],[3,10,3,"10-12",120,90],[3,11,3,"10-12",35,75],[3,12,4,"12-15",80,60]
  ];
  /* Microciclo único da Daiane no GEST_TE (relido em 25/12/2026):
     objetivo, aquecimento e cardio aparecem de forma compacta para ela;
     o campo mobilidade separado está vazio no GEST_TE (null aqui), então
     nada de mobilidade é exibido além do aquecimento prescrito. */
  const daianeWorkout = {id:"30000000-0000-4000-8000-000000000101",student_id:daianeId,name:"Treino A",title:"Pernas",microcycle:1,
    microcycle_name:"Corretivo de fortalecimento",microcycle_starts_on:"2027-01-04",microcycle_ends_on:"2027-02-12",
    objective:"Força, resistência, preparação articular",warmup:"Mobilidade de quadril e ombros",
    cardio_weekly_minutes:100,mobility:null,active:true,sort_order:1};
  /* biset_group: mesmo número em exercícios consecutivos = bloco unido
     (2 = BI-SET, 3 = TRI-SET, 4+ = GRUPO; ver nextAfterRpe). null =
     fora de bloco. Sem descanso entre os exercícios do bloco: o
     descanso único é o rest_seconds do último (os demais 0). */
  const daianeRows = [
    [3,"10",0,1,"Bi-set com a cadeira abdutora. PSE alvo 7–8, RIR alvo 2–3."],
    [3,"12",60,1,"Bi-set com o agachamento sumô. PSE alvo 7–8, RIR alvo 2–3."],
    [4,"10",0,2,"Bi-set com a panturrilha em pé."],
    [4,"20",60,2,"Bi-set com o stiff."],
    [4,"15",60,null,"PSE alvo 7–8."],
    [4,"12",60,null,null]
  ];
  /* Ficha de demonstração do painel (student_files/avaliações/relatório):
     Aluno Teste é fictício e completo para aprovar a tela; a Daiane entra
     só com o nome e o resto "não registrado — confirmar", sem inventar
     dado de saúde/financeiro dela. Na publicação a demo é esvaziada e o
     backend está ligado, então nada disto aparece para ninguém. */
  const demoNow = "2026-12-20T12:00:00.000Z";
  const demoStudentFiles = [
    {gest_id:900001,student_id:studentId,active:true,name:"Aluno Teste",modality:"Personal",
     birth_date:"1990-05-10",whatsapp:"54999990000",email:"aluno.teste@exemplo.test",
     objective:"Emagrecimento com manutenção de massa magra",weekly_frequency:3,
     monthly_fee:390,due_day:10,profile:{nickname:"Teste",sex:"Masculino",plan:"Mensal"},
     anamnesis:{
       data:{address:"Rua Exemplo, 100, Centro, Caxias do Sul",cpf:"",weeklyFrequency:3,
         lastMedicalVisit:"2026-11-02",surgery:false,surgeryDetail:"",fracture:true,
         fractureDetail:"Tornozelo esquerdo em 2020",diabetesType1:false,
         cardiovascularDisease:false,cardiovascularDetail:"",weightKg:80.8,heightCm:178,
         tmbKcal:1750,healthPlan:"Não tem",bpSystolic:122,bpDiastolic:80,
         fastingGlucose:92,restingHr:62,
         hypertension:{has:false,medication:""},diabetes:{has:false,medication:""},
         cholesterol:{has:true,medication:""},psychiatric:{has:false,detail:"",subtypes:[],medication:""},
         activityLevel:"Moderadamente ativo",smoker:false,cigarettesPerDay:null,
         stressed:true,alcohol:true,alcoholFrequency:"Fins de semana",
         alcoholQuantity:"2 cervejas por vez",otherInfo:""},
       parqAnswers:[false,false,false,false,true,false,false],parqDate:"2026-12-14",
       updatedAt:1766000000000,formPresent:true,
       texts:{medication:"Rosuvastatina 10 mg à noite",examsClearance:"",
         adherence:"Gosta de treinar de manhã; sono irregular.",
         anamnesis:"Dor leve no tornozelo esquerdo em impacto; progredir com cuidado.",
         healthHistory:"",surgeries:""}},
     updated_at:demoNow,gest_synced_at:demoNow},
    {gest_id:900002,student_id:daianeId,active:true,name:"Daiane",modality:null,
     birth_date:null,whatsapp:null,email:null,objective:null,weekly_frequency:null,
     monthly_fee:null,due_day:null,profile:{},anamnesis:{},
     updated_at:demoNow,gest_synced_at:demoNow}
  ];
  const demoAdminAssessments = [
    {id:"50000000-0000-4000-8000-000000000001",gest_id:910001,student_id:studentId,
     student_gest_id:900001,type:"corporal",assessed_on:"2026-08-10",weight_kg:86.4,
     height_m:1.78,body_fat_pct:25.5,fat_mass_kg:22.0,lean_mass_kg:64.4,bmi:27.3,whr:0.92,
     data:{perimetros:{cintura:94,abdomen:98,quadril:102},
       dobras_cutaneas:{triceps:16,subescapular:20,suprailiaca:24,abdominal:30,coxa:18}},
     conclusion:"Ponto de partida: reduzir gordura mantendo a massa magra.",
     notes:"Avaliação de exemplo da demonstração local.",shared:true,updated_at:demoNow},
    {id:"50000000-0000-4000-8000-000000000002",gest_id:910002,student_id:studentId,
     student_gest_id:900001,type:"corporal",assessed_on:"2026-10-12",weight_kg:83.1,
     height_m:1.78,body_fat_pct:22.8,fat_mass_kg:18.9,lean_mass_kg:64.2,bmi:26.2,whr:0.89,
     data:{perimetros:{cintura:89,abdomen:93,quadril:100},
       dobras_cutaneas:{triceps:14,subescapular:17,suprailiaca:20,abdominal:25,coxa:16}},
     conclusion:"Boa redução de gordura com massa magra praticamente mantida.",
     notes:"Avaliação de exemplo da demonstração local.",shared:true,updated_at:demoNow},
    {id:"50000000-0000-4000-8000-000000000003",gest_id:910003,student_id:studentId,
     student_gest_id:900001,type:"corporal",assessed_on:"2026-12-14",weight_kg:80.8,
     height_m:1.78,body_fat_pct:20.6,fat_mass_kg:16.6,lean_mass_kg:64.2,bmi:25.5,whr:0.86,
     data:{perimetros:{cintura:85,abdomen:89,quadril:99},
       dobras_cutaneas:{triceps:12,subescapular:15,suprailiaca:17,abdominal:21,coxa:14},
       classificacoes:[
         {key:"imc",label:"IMC",value:"25,5 — sobrepeso"},
         {key:"bodyFat",label:"% de gordura",value:"20,6% — bom"},
         {key:"rcq",label:"RCQ",value:"0,86 — adequado"},
         {key:"cinturaAltura",label:"Cintura/altura",value:"0,48 — adequado"}]},
     conclusion:"Evolução consistente: menos gordura, cintura menor e força subindo.",
     notes:"Avaliação de exemplo da demonstração local.",shared:true,updated_at:demoNow},
    {id:"50000000-0000-4000-8000-000000000004",gest_id:910004,student_id:studentId,
     student_gest_id:900001,type:"postural",assessed_on:"2026-12-14",
     data:{postural:{
       studentSummary:"Postura em evolução: ombros e quadril mais alinhados. Segue o trabalho de mobilidade e fortalecimento do plano.",
       desvios:"Leve protusão de ombros (demonstração)",
       corretivos:"Remada e mobilidade torácica (demonstração)",
       metricas:{ombro_direito_graus:12}}},
     conclusion:"Conclusão técnica da demonstração — só para o Tiago.",
     notes:"Observação técnica da demonstração.",shared:true,updated_at:demoNow}
  ];
  const demoAssessmentReports = [
    {id:"60000000-0000-4000-8000-000000000001",gest_id:920001,student_id:studentId,
     student_gest_id:900001,title:"Evolução de agosto a dezembro",
     period_label:"10/08/2026 a 14/12/2026",
     next_steps:"Manter o déficit leve e a proteína do plano.\nProgredir cargas nos básicos.\nReavaliar em 12 semanas.",
     approved:false,assessment_gest_ids:[910001,910003],data:{},updated_at:demoNow}
  ];
  const demoAssessmentPhotos = [
    {id:"70000000-0000-4000-8000-000000000001",gest_id:930001,
     assessment_id:"50000000-0000-4000-8000-000000000003",assessment_gest_id:910003,
     student_id:studentId,student_gest_id:900001,
     storage_path:"demo/aluno-teste/frente.jpg",kind:"frente",
     caption:"Foto postural de frente (demonstração)",shared_with_student:false,
     updated_at:demoNow}
  ];
  const demoCharges = [
    {id:"80000000-0000-4000-8000-000000000001",gest_id:null,student_gest_id:900001,
     student_id:studentId,student_name:"Aluno Teste",competence:"2027-01-01",
     kind:"mensalidade",description:"Mensalidade 01/2027",amount:390,due_day:10,
     paid:false,paid_amount:0,paid_on:null,payment_method:null,notes:null,
     sessions_total:null,sessions_used:0,starts_on:null,valid_until:null,
     session_log:[],origin:"painel",updated_at:demoNow,gest_synced_at:null},
    {id:"80000000-0000-4000-8000-000000000002",gest_id:null,student_gest_id:900001,
     student_id:studentId,student_name:"Aluno Teste",competence:"2027-01-01",
     kind:"pacote",description:"Pacote de aulas (demonstração)",amount:900,due_day:null,
     paid:true,paid_amount:900,paid_on:"2027-01-05",payment_method:"Pix",notes:null,
     sessions_total:10,sessions_used:2,starts_on:"2027-01-05",valid_until:"2027-03-06",
     session_log:[{date:"2027-01-06",type:"aula_dada",note:""},
                  {date:"2027-01-08",type:"falta_sem_aviso",note:""}],
     origin:"painel",updated_at:demoNow,gest_synced_at:null}
  ];
  return {
    version: 2,
    monthlyCharges: demoCharges,
    studentFiles: demoStudentFiles,
    assessments: demoAdminAssessments,
    assessmentReports: demoAssessmentReports,
    assessmentPhotos: demoAssessmentPhotos,
    students: [
      {id:studentId,name:"Aluno Teste",active:true,access_code:DEMO_CODE},
      {id:daianeId,name:"Daiane",active:true,access_code:"TE-DAIANE"}
    ],
    exercises: structuredClone([...SEED_EXERCISES, ...DAIANE_EXERCISES]),
    workouts: [...workouts, daianeWorkout],
    workoutExercises: [
      ...rows.map(([w,e,sets,reps,load,rest],i) => ({
        id:`40000000-0000-4000-8000-${String(i+1).padStart(12,"0")}`,
        workout_id:workouts[w-1].id,
        exercise_id:SEED_EXERCISES[e-1].id,
        sets,reps,prescribed_load_kg:load,rest_seconds:rest,biset_group:null,
        sort_order:(i%4)+1,notes:null
      })),
      ...daianeRows.map(([sets,reps,rest,bisetGroup,notes],i) => ({
        id:`40000000-0000-4000-8000-${String(101+i).padStart(12,"0")}`,
        workout_id:daianeWorkout.id,
        exercise_id:DAIANE_EXERCISES[i].id,
        sets,reps,prescribed_load_kg:null,rest_seconds:rest,biset_group:bisetGroup,
        sort_order:i+1,notes
      }))
    ],
    sessions: [],
    setLogs: [],
    recoveryCheckins: [],
    profileChangeRequests: []
  };
}

function loadDemoDb() {
  try {
    const raw = localStorage.getItem(DEMO_KEY);
    if (raw) {
      const db = JSON.parse(raw);
      if (db && db.version === 2 && Array.isArray(db.students)) {
        const seedMedia = new Map([...SEED_EXERCISES, ...DAIANE_EXERCISES].map(e => [e.id, e]));
        (db.exercises || []).forEach(e => { const seed = seedMedia.get(e.id); if (seed && !e.video_url && seed.video_url) e.video_url = seed.video_url; });
        /* Bancos locais criados antes do fluxo de bloco não têm
           biset_group: preenche só onde o campo nem existe (fill-only),
           sem desfazer um grupo que o Tiago tenha ajustado no painel. */
        const seedBiset = new Map(seedDemoDb().workoutExercises.map(we => [we.id, we.biset_group]));
        let migrated = false;
        (db.workoutExercises || []).forEach(we => {
          if (we.biset_group === undefined && seedBiset.has(we.id)) {
            we.biset_group = seedBiset.get(we.id);
            migrated = true;
          }
        });
        /* Bancos locais anteriores não têm objetivo/aquecimento/cardio
           nem nome/datas do microciclo: preenche só campo ausente/vazio
           a partir do seed (fill-only) e troca o título antigo da Daiane,
           que repetia o nome do microciclo, pelo título atual "Pernas". */
        if (!Array.isArray(db.monthlyCharges)) {
          db.monthlyCharges = seedDemoDb().monthlyCharges;
          migrated = true;
        }
        const seedWorkouts = new Map(seedDemoDb().workouts.map(w => [w.id, w]));
        (db.workouts || []).forEach(w => {
          const seed = seedWorkouts.get(w.id);
          if (!seed) return;
          ["microcycle_name","microcycle_starts_on","microcycle_ends_on","objective","warmup","cardio_weekly_minutes","mobility"].forEach(field => {
            if ((w[field] === undefined || w[field] === null || w[field] === "") && seed[field] !== undefined && seed[field] !== null) {
              w[field] = seed[field];
              migrated = true;
            }
          });
          if (w.id === "30000000-0000-4000-8000-000000000101" && w.title === "Pernas — Corretivo de fortalecimento") {
            w.title = seed.title;
            migrated = true;
          }
        });
        /* Bancos locais anteriores à ficha do painel não têm
           studentFiles/avaliações/relatórios/fotos da demo: preenche só
           o que falta (fill-only), sem tocar no que já foi editado. */
        const seed = seedDemoDb();
        ["studentFiles","assessments","assessmentReports","assessmentPhotos","recoveryCheckins","profileChangeRequests"].forEach((key) => {
          if (!Array.isArray(db[key])) { db[key] = seed[key]; migrated = true; }
        });
        if (migrated) localStorage.setItem(DEMO_KEY, JSON.stringify(db));
        return db;
      }
    }
  } catch (_) {}
  const db = seedDemoDb();
  localStorage.setItem(DEMO_KEY, JSON.stringify(db));
  return db;
}
let demoDb = BACKEND ? null : loadDemoDb();
function saveDemoDb() {
  if (demoDb) localStorage.setItem(DEMO_KEY, JSON.stringify(demoDb));
}

/* Código do aluno lembrado neste aparelho (pedido do Tiago
   02/01/2027): entra direto ao abrir o app, sem digitar toda vez.
   Fica no localStorage do próprio aparelho; "Sair" apaga. Migra o
   código que versões anteriores guardavam só na sessão da aba. */
const ACCESS_CODE_KEY = "te_access_code";
function rememberedAccessCode() {
  try {
    return localStorage.getItem(ACCESS_CODE_KEY) ||
      sessionStorage.getItem(ACCESS_CODE_KEY) || "";
  } catch (_) { return ""; }
}
function rememberAccessCode(code) {
  try { localStorage.setItem(ACCESS_CODE_KEY, code); } catch (_) {}
  try { sessionStorage.removeItem(ACCESS_CODE_KEY); } catch (_) {}
}
function forgetAccessCode() {
  try { localStorage.removeItem(ACCESS_CODE_KEY); } catch (_) {}
  try { sessionStorage.removeItem(ACCESS_CODE_KEY); } catch (_) {}
}

const state = {
  route: IS_PASSWORD_LINK ? "recovery" :
    (location.hash.startsWith("#/admin") ? "admin" : "aluno"),
  recovery: IS_PASSWORD_LINK ? {
    status: AUTH_LINK_ERROR ? "error" : "form",
    message: AUTH_LINK_ERROR
      ? "Este link expirou ou já foi usado. Peça um novo link de recuperação e abra o e-mail mais recente."
      : "",
    busy: false
  } : null,
  adminNotice: "",
  adminEmail: "",
  accessCode: rememberedAccessCode(),
  portal: null,
  selectedWorkoutId: null,
  loadDrafts: {},
  session: null,
  sessionStarting: false,
  summary: null,
  /* Aba do aluno (Treino | Avaliações) e avaliações carregadas sob
     demanda ao abrir a aba; resetados a cada login/logout. */
  studentTab: "capa",
  assessments: {status: "idle", data: null, error: ""},
  /* Gamificação MVP: XP/nível/sequência calculados na leitura; se a RPC
     ainda não existe (migração 24), fica null e nada aparece. */
  gamification: {status: "idle", data: null},
  /* Check-in de recuperação em pop-up (02/01/2027): a partir da
     segunda semana, a cada 7 dias, +30 pontos; aluno não vê carga
     interna/selo. */
  recovery: {status: "idle", current: null, last: null, draft: {}, comment: "", busy: false, snoozeDay: ""},
  assessmentMetric: "weight",
  /* Capa + Meus dados (02/01/2027): cadastro atual e pedido pendente
     de alteração (endereço/telefone/e-mail) aguardando o Tiago. */
  myData: {status: "idle", current: null, pending: null, draft: null, busy: false, notice: null},
  profileNotice: null,
  restEndsAt: null,
  restTotal: 0,
  /* Descanso do bloco (bi-set/tri-set/grupo): só ao fim da volta, no
     último exercício, contado por inteiro, sem botão Pular e sem
     liberar o próximo início antes do sinal. Entre os exercícios do
     bloco não há descanso. Fora de bloco, como antes (com Pular). */
  restLock: false,
  restTargetName: null,
  adminUser: null,
  adminDemo: false,
  adminData: null,
  selectedStudentId: null,
  selectedAdminWorkoutId: null,
  exerciseGroupFilter: "TODOS",
  libraryExerciseId: null,
  generatedCode: "",
  viewedCode: null,
  busy: false,
  /* Ficha do aluno no painel (Fase 1 "ver e editar no app"): lista com
     busca/filtro, abas Cadastro|Anamnese|Avaliações|Treino, rascunhos
     vivos (nada se perde ao trocar de seção) e retorno salvo/erro. */
  adminSearch: "",
  adminFilter: "ativos",
  adminTab: "cadastro",
  selectedEntryKey: null,
  draftKey: null,
  cadastroDraft: null,
  anamDraft: null,
  anamSection: "dados",
  anamDirty: false,
  cadastroDirty: false,
  fileNotice: null,
  exportRange: "30",
  exportSinceDate: "",
  exportNotice: "",
  adminFilesError: "",
  /* Financeiro (Fase 2): área própria do painel, mês a partir de
     jan/2027, caixinha pago/em aberto de um toque. */
  adminArea: "alunos",
  finMonth: null,
  finNotice: null,
  finEditingId: null,
  finFilter: "todas",
  /* Relatório de entradas: trimestral/semestral/anual com gráficos. */
  finView: "mes",
  finReportPeriod: "anual",
  finReportYear: null,
  finReportPart: null,
  finReportMonth: null,
  /* Formulários pendentes (cadastro+anamnese, 2026-12-30). */
  formError: "", formNotice: null,
  /* Prescrever no painel (sem IA): rascunho em cards, descartável. */
  prescStudentId: null, prescWorkoutId: null, prescDraft: null,
  prescSwapKey: null, prescEditingKey: null,
  prescSwapSearch: "", prescAddSearch: "",
  prescGroupAddKey: null, prescGroupAddSearch: "",
  selectedSubmissionId: null, formLinkGestId: null, formChecked: null
};

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.remove("show"), 3600);
}

function shell(content) {
  /* Aluno não vê atalho para o painel: a navegação Aluno/Painel só
     aparece para o Tiago já logado como admin neste aparelho. O
     acesso dele continua pelo endereço direto #/admin. */
  const adminNav = adminLoggedIn() ? `
    <nav class="top-actions" aria-label="Áreas do aplicativo">
      <a class="btn ${state.route === "aluno" ? "red" : "ghost"} small" href="#/aluno">Aluno</a>
      <a class="btn ${state.route === "admin" || state.route === "recovery" ? "red" : "ghost"} small" href="#/admin">Painel do Tiago</a>
    </nav>` : "";
  return `
  <header class="topbar"><div class="topbar-inner">
    <img class="logo" src="assets/logo-te-simbolo.png" alt="Logo TE de Tiago Echer">
    <div class="brand"><strong>TIAGO ECHER</strong><span>PERSONAL TRAINER</span></div>
    ${adminNav}
  </div></header>
  <main class="wrap">
    ${BACKEND ? "" : `<div class="demo-banner">MODO DEMONSTRAÇÃO LOCAL — sem backend conectado. Os registros ficam só neste navegador e não sincronizam com o Tiago. Código do aluno: <strong>${DEMO_CODE}</strong></div>`}
    ${content}
  </main>
  ${state.restEndsAt ? `<div class="rest"><span>${state.restLock ? "Intervalo" : "Descanso"} <span id="rest-clock">${fmtTime(restRemaining())}</span>${state.restLock && state.restTargetName ? ` · próximo: ${esc(state.restTargetName)}` : ""}</span>${state.restLock ? "" : `<button data-action="skip-rest">Pular</button>`}</div>` : ""}
  `;
}

function render() {
  /* Cada exercício é um card inteiro que encaixa na tela ao rolar.
     A classe fica no <html> porque quem rola é a página; no painel,
     nas avaliações e no login ela é removida e a rolagem é normal. */
  const cardsSnap = state.route === "aluno" && state.studentTab === "treino" &&
    Boolean(state.portal && currentWorkout());
  document.documentElement.classList.toggle("student-cards-snap", cardsSnap);
  /* Parágrafos homogêneos valem só para a página do aluno. */
  document.documentElement.classList.toggle("student-page", state.route === "aluno");
  $("#app").innerHTML = shell(
    state.route === "recovery" ? renderRecovery() :
    state.route === "admin" ? renderAdmin() : renderStudent());
}

function currentWorkout() {
  return state.portal?.workouts?.find(w => w.id === state.selectedWorkoutId) || state.portal?.workouts?.[0] || null;
}
/* Microciclo no topo do aluno: quando o treino traz nome e datas do
   microciclo (caso da Daiane), eles aparecem no subtítulo; sem esses
   dados, fica só "Microciclo N" como no piloto. Objetivo, aquecimento
   e cardio da semana vão numa faixa compacta antes dos exercícios
   (renderWorkoutGuide), só quando cadastrados. */
function fmtDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}
function microcycleLabel(workout) {
  const name = String(workout?.microcycle_name || "").trim();
  const start = fmtDay(workout?.microcycle_starts_on);
  const end = fmtDay(workout?.microcycle_ends_on);
  if (name) return start && end ? `${name} · ${start} a ${end}` : name;
  const raw = workout?.microcycle ?? workout?.microcycle_number ??
    state.portal?.microcycle ?? state.portal?.student?.microcycle;
  const n = Number(raw);
  return `Microciclo ${Number.isFinite(n) && n > 0 ? Math.floor(n) : 1}`;
}
/* Faixa discreta antes dos exercícios: aquecimento do treino, cardio da
   semana e objetivo do microciclo, uma linha curta cada, sem card grande.
   Mobilidade (campo separado) só aparece se estiver preenchida; no
   treino da Daiane ela está vazia e nada é inventado. Sem nenhum desses
   dados (piloto), a faixa nem é renderizada. */
function renderWorkoutGuide(workout) {
  const warmup = String(workout?.warmup || "").trim();
  const mobility = String(workout?.mobility || "").trim();
  const objective = String(workout?.objective || "").trim();
  const cardio = Number(workout?.cardio_weekly_minutes);
  const lines = [];
  if (warmup) lines.push(`<p class="guide-line"><strong>Aquecimento:</strong> ${esc(warmup)}</p>`);
  if (mobility) lines.push(`<p class="guide-line"><strong>Mobilidade:</strong> ${esc(mobility)}</p>`);
  if (Number.isFinite(cardio) && cardio > 0) lines.push(`<p class="guide-line"><strong>Cardio da semana:</strong> ${cardio} min semanais</p>`);
  if (objective) lines.push(`<p class="guide-line"><strong>Objetivo:</strong> ${esc(objective)}</p>`);
  if (!lines.length) return "";
  return `<section class="workout-guide" aria-label="Aquecimento, cardio e objetivo do microciclo">${lines.join("")}</section>`;
}
function setKey(weId, setNumber) { return `${weId}:${setNumber}`; }
function getSetState(weId, setNumber) {
  if (!state.session) return {status:"pending",duration_seconds:null,rpe:null};
  return state.session.sets[setKey(weId,setNumber)] || {status:"pending",duration_seconds:null,rpe:null};
}
/* A execução é sequencial: um único botão por exercício inicia a próxima
   série pendente e, enquanto ela roda, o mesmo botão conclui essa série.
   Os estados individuais continuam guardados para tempo/PSE e relatório,
   mas não viram uma linha/botão para cada série na tela do aluno. */
function exerciseSetProgress(ex) {
  const total = Math.max(0, Number(ex?.sets || 0));
  const states = Array.from({length:total}, (_,i) => getSetState(ex.id, i + 1));
  const doneCount = states.filter(st => st.status === "done").length;
  const runningIndex = states.findIndex(st => st.status === "running");
  const nextIndex = states.findIndex(st => st.status !== "done" && st.status !== "running");
  return {
    total,
    states,
    doneCount,
    remainingCount: Math.max(0, total - doneCount),
    runningNumber: runningIndex >= 0 ? runningIndex + 1 : null,
    nextNumber: nextIndex >= 0 ? nextIndex + 1 : null,
    complete: total > 0 && doneCount === total
  };
}
/* BISET-NAV-START — funções puras, sem DOM, testadas em tests/biset-nav.test.mjs.
   Bloco agrupado = sequência de 2+ exercícios consecutivos com o mesmo
   biset_group (não nulo): 2 = BI-SET, 3 = TRI-SET, 4+ = GRUPO.
   O fluxo é o mesmo para todos. Exercício sozinho com grupo, ou sem grupo,
   segue o fluxo comum, sem navegação automática. */
function blockLabelFor(size) {
  if (size === 2) return "BI-SET";
  if (size === 3) return "TRI-SET";
  return "GRUPO";
}
function blockFor(exercises, index) {
  const list = Array.isArray(exercises) ? exercises : [];
  const ex = list[index];
  const group = ex?.biset_group;
  if (!ex || group === null || group === undefined || group === "") return null;
  const sameGroup = (e) => e && e.biset_group !== null && e.biset_group !== undefined &&
    String(e.biset_group) === String(group);
  let firstIndex = index;
  while (firstIndex > 0 && sameGroup(list[firstIndex - 1])) firstIndex--;
  let lastIndex = index;
  while (lastIndex < list.length - 1 && sameGroup(list[lastIndex + 1])) lastIndex++;
  const members = list.slice(firstIndex, lastIndex + 1);
  if (members.length < 2) return null;
  return {
    group,
    members,
    size: members.length,
    label: blockLabelFor(members.length),
    first: members[0],
    second: members[1],
    firstIndex,
    lastIndex,
    secondIndex: firstIndex + 1,
    position: index - firstIndex + 1
  };
}
/* Nome antigo mantido: o par de bi-set é o bloco de tamanho 2. */
const bisetPairFor = blockFor;

/* Decide o que acontece depois que a aluna classifica a PSE de uma série.
   doneCounts = séries feitas por exercício JÁ incluindo a que acabou.
   - Dentro do bloco: vai ao próximo exercício do bloco com série pendente
     (na ordem; ao fechar a volta, retorna ao primeiro pendente do bloco).
     SEM descanso entre os exercícios do bloco (restSeconds 0 = direto):
     o descanso único do bloco — rest_seconds do último exercício dele —
     só conta ao fechar a volta ou o bloco inteiro. Quem chama conta esse
     descanso e só libera o próximo início quando ele termina.
   - Bloco fechado (todos completos) -> avança ao próximo exercício com
     série pendente depois do bloco (targetId null se não houver), com o
     descanso do bloco contando.
   - Fora de bloco ou ajuste de esforço -> fica onde está (fluxo atual;
     quem chama não mexe no descanso, que já começou ao concluir).
   - Só este exercício ainda pendente no bloco (séries em número desigual
     ou ordem manual): fica neste, com o descanso do bloco. */
function nextAfterRpe(exercises, doneCounts, currentId, options = {}) {
  const list = Array.isArray(exercises) ? exercises : [];
  const index = list.findIndex((e) => e.id === currentId);
  const current = list[index];
  const stay = (reason, extra = {}) => ({
    type: "stay", reason, targetId: currentId ?? null,
    restSeconds: 0, applyRest: false, inBlock: false, inBiset: false,
    blockComplete: false, pairComplete: false, blockSize: 0, blockLabel: null,
    ...extra
  });
  if (!current) return stay("not-found", { targetId: null });
  if (options.adjusting) return stay("adjusting");
  const block = blockFor(list, index);
  if (!block) return stay("not-in-block");
  const done = (e) => Math.max(0, Number(doneCounts?.[e.id] || 0));
  const pending = (e) => done(e) < Math.max(0, Number(e.sets || 0));
  const restOf = (e) => Math.max(0, Number(e.rest_seconds || 0));
  /* Descanso único do bloco: o do último exercício dele. Os descansos
     cadastrados nos demais exercícios do bloco são ignorados aqui
     (dados antigos podem ter valor neles; aprovar no Prescrever zera). */
  const blockRest = restOf(block.members[block.size - 1]);
  const base = {
    restSeconds: blockRest, applyRest: true,
    inBlock: true, inBiset: true,
    blockSize: block.size, blockLabel: block.label
  };
  const pos = block.position - 1;
  const ordered = [...block.members.slice(pos + 1), ...block.members.slice(0, pos)];
  const target = ordered.find((e) => pending(e)) || null;
  if (target) {
    const wraps = block.members.indexOf(target) < pos;
    return {
      ...base,
      /* Direto ao próximo do bloco, sem descanso; o descanso do bloco
         só conta quando a volta fecha (retorno ao início). */
      restSeconds: wraps ? blockRest : 0,
      type: wraps ? "block-return" : "block-next",
      reason: wraps ? "return-to-block-start" : "go-to-next-in-block",
      targetId: target.id, blockComplete: false, pairComplete: false
    };
  }
  if (pending(current)) {
    return stay("block-partners-complete", { ...base, targetId: current.id });
  }
  const next = list.slice(block.lastIndex + 1).find((e) => pending(e)) || null;
  return {
    ...base,
    type: "advance", reason: "block-complete",
    targetId: next ? next.id : null, blockComplete: true, pairComplete: true
  };
}
/* BISET-NAV-END */

function renderSetControl(ex, compact = false) {
  const progress = exerciseSetProgress(ex);
  const status = progress.total === 0
    ? "Sem séries prescritas"
    : progress.complete
      ? "Exercício concluído"
      : progress.runningNumber
        ? `Fazendo série ${progress.runningNumber} de ${progress.total}`
        : `Próxima série ${progress.nextNumber} de ${progress.total}`;
  const detail = progress.total === 0
    ? "Fale com o Tiago se faltar a prescrição."
    : `${progress.doneCount} ${progress.doneCount === 1 ? "feita" : "feitas"} · ${progress.remainingCount} ${progress.remainingCount === 1 ? "restante" : "restantes"}`;
  const percent = progress.total ? Math.round(progress.doneCount / progress.total * 100) : 0;
  const button = progress.complete || progress.total === 0
    ? `<button type="button" class="btn ${progress.complete ? "green" : "ghost"} set-control-button" disabled>${progress.complete ? "✓ Séries concluídas" : "Sem séries"}</button>`
    : progress.runningNumber
      ? `<button type="button" class="btn red set-control-button" data-action="finish-set" data-we="${ex.id}" aria-label="Concluir série ${progress.runningNumber} de ${esc(ex.name)}">Concluir série</button>`
      : restLocked()
        ? `<button type="button" class="btn ghost set-control-button" disabled aria-label="Aguardando o intervalo terminar para iniciar a série ${progress.nextNumber} de ${esc(ex.name)}">Aguardando intervalo</button>`
        : `<button type="button" class="btn set-control-button" data-action="start-set" data-we="${ex.id}" aria-label="Iniciar série ${progress.nextNumber} de ${esc(ex.name)}">Iniciar série</button>`;
  /* Correções discretas, iguais às do portal: cancelar a série em andamento,
     ajustar o esforço da última feita ou desfazê-la se o toque foi engano.
     Sem isso, um toque errado sujaria tempo e PSE que o Tiago usa nos cálculos. */
  const lastDoneIndex = progress.states.map((st,i)=>st.status==="done"?i:-1)
    .reduce((a,b)=>Math.max(a,b),-1);
  const lastDone = lastDoneIndex >= 0 ? progress.states[lastDoneIndex] : null;
  const extra = !state.session ? ""
    : progress.runningNumber
      ? `<div class="set-extra"><button type="button" class="btn-texto" data-action="cancel-set" data-we="${ex.id}" aria-label="Cancelar série ${progress.runningNumber} de ${esc(ex.name)}">Cancelar série</button></div>`
      : lastDone
        ? `<div class="set-extra"><span>Série ${lastDoneIndex+1} feita</span><button type="button" class="btn-texto" data-action="adjust-rpe" data-we="${ex.id}" data-set="${lastDoneIndex+1}" aria-label="${lastDone.rpe == null ? "Informar" : "Ajustar"} a percepção de esforço da série ${lastDoneIndex+1} de ${esc(ex.name)}">${lastDone.rpe == null ? "Informar esforço" : "Ajustar esforço"}</button><button type="button" class="btn-texto" data-action="undo-set" data-we="${ex.id}" data-set="${lastDoneIndex+1}" aria-label="Desfazer série ${lastDoneIndex+1} de ${esc(ex.name)}">Desfazer</button></div>`
        : "";
  return `<div class="set-control ${compact ? "compact" : ""} ${progress.runningNumber ? "running" : ""} ${progress.complete ? "done" : ""}" aria-label="Progresso das séries de ${esc(ex.name)}">
    <div class="set-progress-copy">
      <strong>${status}</strong>
      <span>${detail}</span>
    </div>
    <div class="set-progress" role="progressbar" aria-label="${progress.doneCount} de ${progress.total} séries feitas" aria-valuemin="0" aria-valuemax="${progress.total}" aria-valuenow="${progress.doneCount}">
      <div style="width:${percent}%"></div>
    </div>
    ${button}
    ${extra}
  </div>`;
}
function sessionElapsed() {
  if (!state.session) return 0;
  const end = state.session.pausedAt || Date.now();
  return Math.max(0, Math.floor((end - state.session.startedAtEpoch - state.session.pausedTotalMs) / 1000));
}
function restRemaining() {
  return state.restEndsAt ? Math.max(0, Math.ceil((state.restEndsAt - Date.now()) / 1000)) : 0;
}
function saveCurrentSession() {
  if (state.session && state.portal) {
    localStorage.setItem(CURRENT_KEY, JSON.stringify({
      studentId: state.portal.student.id,
      session: state.session
    }));
  } else {
    localStorage.removeItem(CURRENT_KEY);
  }
}
function restoreCurrentSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(CURRENT_KEY) || "null");
    if (saved && state.portal && saved.studentId === state.portal.student.id &&
        state.portal.workouts.some(w => w.id === saved.session.workoutId)) {
      state.session = saved.session;
      state.selectedWorkoutId = saved.session.workoutId;
      /* Intervalo em contagem sobrevive ao recarregamento, com a trava. */
      const rest = saved.session.rest;
      if (rest && rest.endsAt > Date.now()) {
        state.restEndsAt = rest.endsAt;
        state.restTotal = rest.total || 0;
        state.restLock = Boolean(rest.lock);
        state.restTargetName = rest.targetName || null;
      } else if (rest) {
        delete state.session.rest;
      }
    }
  } catch (_) {}
}

/* Rolagem/foco automáticos do bloco: depois da PSE a tela vai sozinha ao
   card inteiro do exercício certo, sem toque extra de navegação. O botão "Iniciar série" do destino recebe o foco (sem rolar
   de novo) para a próxima ação estar pronta; se a aluna já tocou em outra
   coisa nesse meio-tempo, o foco não é roubado. */
function scrollToExercise(weId) {
  requestAnimationFrame(() => {
    const el = document.getElementById(`exercise-${weId}`);
    if (!el) return;
    const reduced = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    el.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    const btn = el.querySelector('[data-action="start-set"]');
    if (btn) {
      setTimeout(() => {
        if (!document.activeElement || document.activeElement === document.body) {
          btn.focus({ preventScroll: true });
        }
      }, reduced ? 0 : 450);
    }
  });
}
function scrollToFinishCard() {
  requestAnimationFrame(() => {
    const reduced = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    document.querySelector(".finish-card")
      ?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  });
}

/* ---------- PWA: instalar na tela inicial ----------
   Botão discreto na entrada do aluno, no topo do treino, no login do
   painel e dentro do painel logado. No Android/Chrome
   usa o prompt nativo (beforeinstallprompt); sem prompt (iPhone/Safari ou
   navegador que não oferece), mostra instruções curtas. Já instalado
   (display-mode standalone / navigator.standalone), o botão some. */
let deferredInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
});
window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  state.installHelp = false;
  $$(".install-wrap").forEach((el) => el.remove());
  toast("Treino TE instalado na tela inicial.");
});
function isInstalledApp() {
  return window.matchMedia?.("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;
}
function renderInstallButton() {
  if (isInstalledApp()) return "";
  return `<div class="install-wrap">
    <button type="button" class="btn ghost small install-btn" data-action="install-app"
            aria-expanded="${state.installHelp ? "true" : "false"}">Instalar na tela inicial</button>
    ${state.installHelp ? `<div class="install-help" role="note">
      <p><strong>Android:</strong> toque no menu ⋮ do navegador e em “Instalar app” ou “Adicionar à tela inicial”.</p>
      <p><strong>iPhone:</strong> toque em Compartilhar e depois em “Adicionar à Tela de Início”.</p>
      <p>Depois é só abrir pelo ícone <strong>Treino TE</strong>, como um aplicativo.</p>
    </div>` : ""}
  </div>`;
}
async function installApp() {
  if (deferredInstallPrompt) {
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice.catch(() => null);
    if (choice?.outcome === "accepted") state.installHelp = false;
    render();
    return;
  }
  // Sem prompt nativo: alterna as instruções, preservando o que foi digitado.
  const codeInput = $("#access-code");
  if (codeInput) state.accessCode = codeInput.value;
  const emailInput = $("#admin-email");
  if (emailInput) state.adminEmail = emailInput.value;
  state.installHelp = !state.installHelp;
  render();
}
function showUpdateBanner() {
  if (document.querySelector("#update-banner")) return;
  const banner = document.createElement("button");
  banner.id = "update-banner";
  banner.type = "button";
  banner.textContent = "Nova versão do app — toque para atualizar";
  banner.addEventListener("click", () => location.reload());
  document.body.appendChild(banner);
}
function registerServiceWorker() {
  const secure = location.protocol === "https:" ||
    ["localhost", "127.0.0.1"].includes(location.hostname);
  if (!secure || !("serviceWorker" in navigator)) return;
  // SW novo assumiu com a página aberta: avisa sem recarregar sozinho,
  // para não interromper treino em andamento nem edição no painel.
  // Na primeira instalação não há controlador anterior: sem aviso.
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) showUpdateBanner();
  });
  // Caminho relativo: funciona na subpasta do GitHub Pages (/treino-aluno-te/).
  // updateViaCache "none": o sw.js é sempre conferido na rede, nunca
  // servido do cache HTTP — atualização chega sem fechar o app.
  navigator.serviceWorker.register("sw.js", {scope: "./", updateViaCache: "none"})
    .then((registration) => {
      registration.update().catch(() => {});
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          registration.update().catch(() => {});
        }
      });
    })
    .catch(() => {});
}


/* PROFILE-START — capa do aluno + Meus dados (aprovado 02/01/2027).
   Alteração de endereço/telefone/e-mail NÃO grava direto: vira pedido
   pendente e só vale depois que o Tiago confirma no painel. */
const PROFILE_FIELDS = [
  ["whatsapp", "Telefone / WhatsApp"],
  ["email", "E-mail"],
  ["address", "Endereço"]
];
function profileNorm(v) { return String(v ?? "").trim(); }
function profileChangeDiff(current, draft) {
  const changes = {};
  for (const [key] of PROFILE_FIELDS) {
    const from = profileNorm(current?.[key]);
    const to = profileNorm(draft?.[key]);
    if (from !== to) changes[key] = {from: from || null, to: to || null};
  }
  return changes;
}
function profileValidate(draft) {
  const errors = [];
  const email = profileNorm(draft?.email);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    errors.push("E-mail inválido — confira o endereço ou deixe vazio.");
  const whatsapp = profileNorm(draft?.whatsapp);
  if (whatsapp && whatsapp.replace(/\D/g, "").length < 8)
    errors.push("Telefone muito curto — confira o número ou deixe vazio.");
  if (whatsapp.length > 40) errors.push("Telefone longo demais.");
  if (email.length > 160) errors.push("E-mail longo demais.");
  if (profileNorm(draft?.address).length > 300)
    errors.push("Endereço longo demais — resume em até 300 caracteres.");
  return errors;
}
function profileShow(v) {
  const t = profileNorm(v);
  return t || "não registrado — confirmar";
}
/* PROFILE-END */

function renderStudentCover(workout) {
  const pending = state.myData.pending;
  return `
  <section class="hero student-cover">
    <img class="student-cover-logo" src="assets/logo-te-transparent.png"
         alt="Logo TE de Tiago Echer Personal Trainer">
    <div class="student-cover-text">
      <h1>Treino TE</h1>
      <p>Olá, ${esc(state.portal.student.name)}</p>
    </div>
  </section>
  ${renderStudentMainTabs()}
  ${renderGamificationCard() ||
    `<section class="card gam-card"><strong>Teu progresso</strong>
     <p class="muted small">Pontos e nível carregam ao entrar; treina para somar pontos — eles só sobem.</p></section>`}
  ${renderRecoveryCard()}
  <section class="card student-cover-card" aria-label="Treino de hoje">
    <h2>Treino de hoje</h2>
    ${workout ? `<p class="cover-workout-name"><strong>${esc(workout.name)}</strong>${workout.title ? `<span>${esc(workout.title)}</span>` : ""}</p>
    <p class="muted small cover-meta">${microcycleLabel(workout).split(" · ").map(part => `<span>${esc(part)}</span>`).join("")}<span>${workout.exercises.length} exercícios</span></p>
    <button type="button" class="btn red" data-action="set-student-tab" data-tab="treino">Começar treino</button>`
    : `<p>Ainda não há treino ativo para você. Fale com o Tiago.</p>`}
  </section>
  <section class="card student-cover-card" aria-label="Meus dados">
    <h2>Meus dados</h2>
    <p class="muted small">Telefone, e-mail e endereço do teu cadastro.
    Mudou algum? Edita aqui — a alteração só vale depois que o Tiago confirmar.</p>
    ${pending ? `<p><span class="badge amber">Aguardando confirmação do Tiago</span></p>` : ""}
    <button type="button" class="btn ghost" data-action="set-student-tab" data-tab="dados">Ver e editar meus dados</button>
  </section>
  ${renderRecoveryPopup()}`;
}
function renderStudentMyData() {
  const md = state.myData;
  const draft = md.draft || md.current || {whatsapp: "", email: "", address: ""};
  const pending = md.pending;
  const field = (key, label, attrs) => `
    <label for="mydata-${key}">${label}</label>
    <input id="mydata-${key}" data-profile-field="${key}" ${attrs}
           value="${esc(draft[key] ?? "")}"
           placeholder="não registrado — confirmar">`;
  return `
  <section class="hero">
    <h1>Meus dados</h1>
    <p class="hero-subtitle"><span class="microcycle-label">Cadastro</span><span>Alterações passam pela confirmação do Tiago</span></p>
  </section>
  ${renderStudentMainTabs()}
  <section class="card" aria-label="Meus dados de cadastro">
    ${md.status === "loading" ? `<p>Carregando teus dados…</p>` : ""}
    ${md.notice ? `<div class="file-alert ${md.notice.kind === "error" ? "error" : ""}" role="status">${esc(md.notice.text)}</div>` : ""}
    ${pending ? `<div class="file-alert" role="status">
      <strong>Aguardando confirmação do Tiago.</strong>
      Enquanto ele não confirma, vale o cadastro atual.
      ${PROFILE_FIELDS.filter(([k]) => pending.changes?.[k]).map(([k, label]) =>
        `<br>${label}: ${esc(profileShow(pending.changes[k].from))} → <strong>${esc(profileShow(pending.changes[k].to))}</strong>`).join("")}
    </div>` : ""}
    <label for="mydata-name">Nome</label>
    <input id="mydata-name" value="${esc(state.portal.student.name)}" readonly>
    <p class="muted small">Nome é somente leitura — para corrigir, fala com o Tiago.</p>
    ${field("whatsapp", "Telefone / WhatsApp", `inputmode="tel" autocomplete="tel" placeholder="Ex.: (54) 99999-0000"`)}
    ${field("email", "E-mail", `type="email" autocomplete="email"`)}
    <label for="mydata-address">Endereço</label>
    <textarea id="mydata-address" data-profile-field="address" rows="2"
      placeholder="Rua, número, bairro, cidade">${esc(draft.address ?? "")}</textarea>
    <p class="muted small">Ao enviar, nada muda na hora: o Tiago recebe o pedido,
    confere o antes → novo no painel e confirma. Só então o cadastro novo vale.</p>
    <button type="button" class="btn red" data-action="profile-submit" ${md.busy ? "disabled" : ""}>
      ${md.busy ? "Enviando…" : "Enviar para confirmação"}</button>
  </section>
  ${renderRecoveryPopup()}`;
}
async function loadMyData() {
  if (state.myData.status === "loading") return;
  state.myData = {...state.myData, status: "loading"};
  try {
    let data;
    if (BACKEND) {
      const res = await sb.rpc("student_get_my_data", {p_access_code: state.accessCode});
      if (res.error) throw res.error;
      data = res.data;
    } else {
      const file = (demoDb.studentFiles || [])
        .find((f) => f.student_id === state.portal.student.id);
      data = {
        current: {whatsapp: file?.whatsapp || "", email: file?.email || "",
          address: file?.anamnesis?.data?.address || ""},
        pending: (demoDb.profileChangeRequests || [])
          .find((r) => r.student_id === state.portal.student.id && r.status === "pending") || null
      };
    }
    state.myData = {status: "ready", current: data?.current || null,
      pending: data?.pending || null,
      draft: {...(data?.current || {})}, busy: false, notice: state.myData.notice};
  } catch (_) {
    /* Migração 43 ainda não rodada: capa/treino funcionam; Meus dados
       avisa ao tentar enviar, sem travar o portal. */
    state.myData = {status: "error", current: null, pending: null,
      draft: {whatsapp: "", email: "", address: ""}, busy: false,
      notice: {kind: "error", text: "Meus dados ainda não liberados no sistema — fala com o Tiago para atualizar teu cadastro."}};
  }
  render();
}
async function submitProfileChange() {
  const draft = state.myData.draft || {};
  const errors = profileValidate(draft);
  if (errors.length) {
    state.myData.notice = {kind: "error", text: errors.join(" ")}; render(); return;
  }
  const changes = profileChangeDiff(state.myData.current, draft);
  if (!Object.keys(changes).length) {
    state.myData.notice = {kind: "ok", text: "Nada mudou em relação ao cadastro atual."};
    render(); return;
  }
  state.myData.busy = true; render();
  try {
    let pending;
    if (BACKEND) {
      const {data, error} = await sb.rpc("student_submit_profile_change", {
        p_access_code: state.accessCode,
        p_whatsapp: profileNorm(draft.whatsapp) || null,
        p_email: profileNorm(draft.email) || null,
        p_address: profileNorm(draft.address) || null});
      if (error) throw error;
      pending = data?.pending || null;
    } else {
      demoDb.profileChangeRequests = demoDb.profileChangeRequests || [];
      pending = demoDb.profileChangeRequests
        .find((r) => r.student_id === state.portal.student.id && r.status === "pending");
      if (pending) { pending.changes = changes; pending.created_at = new Date().toISOString(); }
      else {
        pending = {id: uid(), student_id: state.portal.student.id,
          student_name: state.portal.student.name, changes,
          status: "pending", created_at: new Date().toISOString()};
        demoDb.profileChangeRequests.push(pending);
      }
      saveDemoDb();
    }
    state.myData.pending = pending;
    state.myData.notice = {kind: "ok",
      text: "Pedido enviado. Aguardando confirmação do Tiago — o cadastro atual continua valendo até lá."};
    toast("Pedido enviado para confirmação do Tiago.");
  } catch (e) {
    state.myData.notice = {kind: "error",
      text: `Não foi possível enviar: ${e.message || "tente de novo."}`};
  } finally {
    state.myData.busy = false; render();
  }
}
function profileRequests() { return state.adminData?.profileRequests || []; }
function pendingProfileRequests() {
  return profileRequests().filter((r) => r.status === "pending");
}
function renderProfileRequests() {
  const pending = pendingProfileRequests();
  return `
  ${state.profileNotice ? `<div class="file-alert ${state.profileNotice.kind === "error" ? "error" : ""}" role="status">${esc(state.profileNotice.text)}</div>` : ""}
  <section class="card" aria-label="Pedidos de alteração de cadastro">
    <h2>Alterações de cadastro aguardando confirmação (${pending.length})</h2>
    <p class="small muted">O aluno editou telefone, e-mail ou endereço no app.
    Nada vale até você confirmar; recusar mantém o cadastro como está.</p>
    ${pending.length ? pending.map((r) => `
    <article class="card profile-request" aria-label="Pedido de ${esc(r.student_name || "aluno")}">
      <div class="row spread"><strong>${esc(r.student_name || "Aluno")}</strong>
      <span class="badge amber">1 novo</span></div>
      <p class="small muted">Pedido em ${esc(adminFmtDay(r.created_at))}</p>
      <dl class="assess-kv">
      ${PROFILE_FIELDS.filter(([k]) => r.changes?.[k]).map(([k, label]) =>
        `<div><dt>${label}</dt><dd>${esc(profileShow(r.changes[k].from))} → <strong>${esc(profileShow(r.changes[k].to))}</strong></dd></div>`).join("")}
      </dl>
      <div class="row" style="gap:8px;margin-top:10px">
        <button type="button" class="btn red small" data-action="profile-decide" data-id="${esc(r.id)}" data-approve="1">✓ Confirmar</button>
        <button type="button" class="btn ghost small" data-action="profile-decide" data-id="${esc(r.id)}" data-approve="0">Recusar</button>
      </div>
    </article>`).join("") : `<p class="muted">Nenhum pedido aguardando confirmação.</p>`}
  </section>`;
}
async function decideProfileRequest(id, approve) {
  try {
    if (BACKEND) {
      const {error} = await sb.rpc("admin_decide_profile_change_request",
        {p_id: id, p_approve: approve});
      if (error) throw error;
    } else {
      const req = (demoDb.profileChangeRequests || []).find((r) => r.id === id);
      if (!req || req.status !== "pending") throw new Error("Pedido não encontrado.");
      if (approve) {
        const file = (demoDb.studentFiles || [])
          .find((f) => f.student_id === req.student_id);
        if (!file) throw new Error("Aluno sem ficha sincronizada — sincronize antes de confirmar.");
        if (req.changes.whatsapp) file.whatsapp = req.changes.whatsapp.to;
        if (req.changes.email) file.email = req.changes.email.to;
        if (req.changes.address) {
          file.anamnesis = file.anamnesis || {};
          file.anamnesis.data = file.anamnesis.data || {};
          file.anamnesis.data.address = req.changes.address.to || "";
        }
      }
      req.status = approve ? "approved" : "rejected";
      req.reviewed_at = new Date().toISOString();
      saveDemoDb();
    }
    await loadAdminData();
    state.profileNotice = {kind: "ok", text: approve
      ? "Alteração confirmada: cadastro atualizado."
      : "Pedido recusado: cadastro ficou como estava."};
  } catch (e) {
    state.profileNotice = {kind: "error",
      text: `Não foi possível ${approve ? "confirmar" : "recusar"}: ${e.message || "tente de novo."}`};
  }
  render();
}

function renderStudent() {
  if (!state.portal) {
    return `
    <section class="hero">
      <h1>Seu treino, suas cargas, seu progresso.</h1>
      <p>Entre com o código entregue pelo Tiago para ver o treino e ajustar as cargas.</p>
    </section>
    <section class="card" style="max-width:560px;margin:22px auto">
      <h2>Entrar como aluno</h2>
      <label for="access-code">Código de acesso</label>
      <input id="access-code" autocomplete="one-time-code" autocapitalize="characters"
             placeholder="${BACKEND ? "TE-XXXX-XXXX" : DEMO_CODE}" value="${esc(state.accessCode)}">
      <p class="muted small">O código identifica somente o seu treino e fica guardado neste aparelho para você entrar direto da próxima vez. Não compartilhe com outras pessoas; para apagar, toque em Sair.</p>
      <button class="btn red" data-action="student-login" ${state.busy ? "disabled" : ""}>Entrar no meu treino</button>
      ${renderInstallButton()}
    </section>`;
  }

  const workout = currentWorkout();
  if (state.studentTab === "avaliacoes") {
    return `
    <section class="hero">
      <h1>Olá, ${esc(state.portal.student.name)}</h1>
      <p class="hero-subtitle"><span class="microcycle-label">Avaliações</span><span>Tua evolução com o Tiago</span></p>
    </section>
    ${renderStudentMainTabs()}
    ${renderAssessmentsTab()}`;
  }
  if (state.studentTab === "capa") return renderStudentCover(workout);
  if (state.studentTab === "dados") return renderStudentMyData();
  if (!workout) {
    return `
    <section class="hero">
      <h1>Olá, ${esc(state.portal.student.name)}</h1>
      <p class="hero-subtitle"><span class="microcycle-label">Treino</span><span>Sem treino ativo no momento</span></p>
    </section>
    ${renderStudentMainTabs()}
      ${renderRecoveryCard()}
    <section class="card"><h2>Ainda não há treino ativo para você</h2>
      <p>Fale com o Tiago. Tuas avaliações, quando houver, ficam na aba Avaliações.</p>
    </section>
    ${renderRecoveryPopup()}`;
  }
  state.selectedWorkoutId = workout.id;
  const totalSets = workout.exercises.reduce((a,e) => a + Number(e.sets || 0), 0);
  const doneSets = state.session && state.session.workoutId === workout.id
    ? Object.values(state.session.sets).filter(s => s.status === "done").length : 0;
  const inSession = state.session && state.session.workoutId === workout.id;
  const paused = Boolean(state.session?.pausedAt);

  return `
  <section class="hero">
    <h1>Olá, ${esc(state.portal.student.name)}</h1>
    <p class="hero-subtitle"><span class="microcycle-label">${esc(microcycleLabel(workout))}</span><span>${esc(workout.name)}${workout.title ? ` — ${esc(workout.title)}` : ""}</span></p>
  </section>

  ${renderStudentMainTabs()}
  ${renderRecoveryCard()}
  <div class="student-workout-head">
  <div class="row spread student-workout-row">
    <div class="tabs student-workout-tabs" role="tablist" aria-label="Treinos do microciclo">
      ${state.portal.workouts.map(w => `<button class="tab ${w.id === workout.id ? "active" : ""}" data-action="select-workout" data-id="${w.id}">${esc(w.name)}</button>`).join("")}
    </div>
    ${inSession
      ? paused
        ? `<button class="btn green small" data-action="resume-session">Continuar</button>`
        : `<button class="btn light small" data-action="pause-session">Pausar</button>`
      : ""}
  </div>

  <div class="workout-progress" aria-label="Progresso do treino">
    <div class="progress" role="progressbar" aria-label="${doneSets} de ${totalSets} séries feitas" aria-valuemin="0" aria-valuemax="${totalSets}" aria-valuenow="${doneSets}"><div style="width:${totalSets ? doneSets/totalSets*100 : 0}%"></div></div>
  </div>
  </div>

  ${renderWorkoutGuide(workout)}

  <section class="exercise-blocks" aria-label="Exercícios do treino, cards inteiros; bi-set, tri-set e grupo num bloco unido">
    ${renderExerciseBlocks(workout)}
  </section>

  <section class="card finish-card student-snap-block">
    <h2>Finalizar sessão</h2>
    <label>Percepção de esforço da sessão (PSE 0–10)</label>
    <div class="rpe" id="session-rpe">
      ${Array.from({length:11},(_,n)=>`<button data-action="session-rpe" data-value="${n}" class="${state.session?.sessionRpe === n ? "selected" : ""}">${n}</button>`).join("")}
    </div>
    <label for="session-comment">Comentário para o Tiago</label>
    <textarea id="session-comment" placeholder="Ex.: senti o ombro no supino, carga leve na última série...">${esc(state.session?.comment || "")}</textarea>
    <div class="row" style="margin-top:14px">
      <button class="btn red" data-action="finish-session" ${!inSession ? "disabled" : ""}>Finalizar e registrar</button>
      ${inSession ? `<button class="btn ghost" data-action="discard-session">Descartar sessão atual</button>` : ""}
    </div>
    <p class="muted small">${BACKEND ? "Ao finalizar, tempos, cargas, PSE e comentário são gravados no banco e aparecem no painel do Tiago." : "Na demonstração, o registro fica salvo neste navegador e aparece no painel do Tiago em modo demonstração."}</p>
  </section>
  ${state.summary ? renderSummary(state.summary) : ""}
  ${renderSetRpeModal()}
  ${renderRecoveryPopup()}`;
}

/* Botão de vídeo discreto: pequeno, sem vermelho em destaque, integrado
   à linha do exercício. Ação principal é navegação direta ao YouTube:
   âncora comum com target="_top" (sai do iframe/webview para a página
   inteira), sem JavaScript interceptando o toque. O player embutido
   falhou no aparelho real (embed bloqueado/não reproduz), então não é
   mais o caminho principal. A sessão é salva no clique (open-video)
   e restaurada ao voltar, sem perder o progresso. */
function videoButton(ex, cls="btn-video-discreto") {
  if (!ex.video_url) return "";
  return `<a class="${cls}" href="${esc(ex.video_url)}" target="_top" rel="noopener" data-action="open-video" aria-label="Ver vídeo de execução de ${esc(ex.name)} no YouTube">▶ Ver vídeo</a>`;
}

/* Miniatura do GIF no painel (editor de treino e biblioteca): toque
   amplia pelo mesmo zoom-gif da visão do aluno. loading=lazy para a
   lista da biblioteca não pesar com centenas de GIFs. Sem GIF, um
   placeholder discreto no mesmo tamanho, sem quebrar o alinhamento. */
function exerciseThumb(ex, cls="") {
  if (!ex.gif_url) {
    return `<span class="ex-thumb ex-thumb-empty ${cls}" aria-label="Sem GIF neste exercício" title="Sem GIF neste exercício">Sem GIF</span>`;
  }
  return `<button type="button" class="ex-thumb ${cls}" data-action="zoom-gif" data-src="${esc(ex.gif_url)}" data-name="${esc(ex.name)}" aria-label="Ampliar GIF de ${esc(ex.name)}"><img src="${esc(ex.gif_url)}" alt="GIF de ${esc(ex.name)}" loading="lazy" decoding="async"></button>`;
}

/* Exercícios do aluno em unidades: avulso é o card inteiro de sempre;
   bi-set/tri-set/grupo é UM bloco externo unido (borda vermelha TE,
   selo do grupo), com os exercícios como subcards numerados na
   sequência 1→2→3, sem descanso entre eles e descanso único ao fim
   do bloco. Séries/reps/carga/PSE continuam por exercício. */
function renderExerciseBlocks(workout) {
  return teExerciseBlocks(workout.exercises).map((unit) => {
    if (unit.type === "single")
      return renderExercise(unit.items[0], unit.start, null);
    const sequence = unit.items.map((_, k) => k + 1).join(" → ");
    return `<section class="exercise-group" aria-label="${unit.label}: ${unit.items.map((e) => esc(e.name)).join(", ")}. Sem descanso entre eles; descanso de ${fmtTime(unit.restSeconds)} só ao fim do bloco.">
      <div class="exercise-group-head">
        <span class="badge red exercise-group-badge">${unit.label}</span>
        <span class="exercise-group-seq">${sequence}</span>
        <span class="small muted">sem descanso entre eles</span>
      </div>
      ${unit.items.map((ex, k) => `
        ${k > 0 ? `<div class="exercise-group-next" aria-hidden="true">↓ sem descanso — direto para o ${k + 1}</div>` : ""}
        ${renderExercise(ex, unit.start + k, {
          label: unit.label, size: unit.size, position: k + 1,
          restSeconds: unit.restSeconds, isLast: k === unit.size - 1})}`).join("")}
      <div class="exercise-group-foot">Descanso do bloco: <strong>${fmtTime(unit.restSeconds)}</strong> — só depois do último exercício (${unit.size}), ao fechar cada volta.</div>
    </section>`;
  }).join("");
}

function renderExercise(ex, idx, group = null) {
  const load = state.session?.loads?.[ex.id] ?? state.loadDrafts[ex.id] ?? teInitialLoadKg(ex);
  const progress = exerciseSetProgress(ex);
  const isNext = state.session?.focusWeId === ex.id;

  return `<article class="card exercise ${group ? "in-group" : ""} ${progress.complete ? "done" : ""} ${progress.runningNumber ? "running" : ""} ${isNext ? "biset-next" : ""}" id="exercise-${ex.id}">
    <div class="exercise-media">
      ${ex.gif_url ? `<img src="${esc(ex.gif_url)}" alt="GIF de ${esc(ex.name)}" data-action="zoom-gif" data-src="${esc(ex.gif_url)}" data-name="${esc(ex.name)}">` : (ex.video_url ? `<div class="card no-gif-video"><p class="small muted">Sem GIF neste exercício</p>${videoButton(ex)}</div>` : `<div class="card">Sem GIF neste exercício</div>`)}
      ${ex.gif_url || ex.video_url ? `<p class="small muted media-hint">${ex.gif_url ? `Toque no <span class="inline-chip chip-gif">GIF</span> para ampliar` : ""}${ex.gif_url && ex.video_url ? " ou em " : ex.video_url ? "Toque em " : ""}${ex.video_url ? `<span class="inline-chip chip-video">▶ Ver vídeo</span> para assistir à execução` : ""}.</p>` : ""}
    </div>
    <div>
      <div class="exercise-head">
        <div class="badges"><span class="badge">Exercício ${idx + 1}</span><span class="badge">${esc(ex.muscle_group)}</span>${group ? `<span class="badge red">${group.label} ${group.position} de ${group.size}</span>` : ""}</div>
        <h3>${esc(ex.name)}</h3>
      </div>
      <div class="exercise-metrics" aria-label="Séries, repetições, intervalo e carga">
        <div class="metric-item"><span>Séries</span><strong>${ex.sets}</strong></div>
        <div class="metric-item"><span>Reps</span><strong>${esc(ex.reps)}</strong></div>
        <div class="metric-item"><span>Intervalo</span><strong>${group ? (group.isLast ? fmtTime(group.restSeconds) : "direto") : fmtTime(ex.rest_seconds)}</strong></div>
        <div class="metric-item metric-load">
          <label for="load-${ex.id}">Carga (kg)</label>
          <div class="loadbox compact-loadbox">
            <button type="button" class="stepper" data-action="load-step" data-we="${ex.id}" data-step="-2.5" aria-label="Diminuir carga de ${esc(ex.name)}">−</button>
            <input id="load-${ex.id}" inputmode="decimal" data-load-input="${ex.id}" value="${esc(load)}" aria-label="Carga usada em kg de ${esc(ex.name)}"${ex.prescribed_load_kg !== null && ex.prescribed_load_kg !== undefined ? ` title="Carga prescrita: ${esc(ex.prescribed_load_kg)} kg"` : ""}>
            <button type="button" class="stepper" data-action="load-step" data-we="${ex.id}" data-step="2.5" aria-label="Aumentar carga de ${esc(ex.name)}">+</button>
          </div>
          ${ex.prescribed_load_kg !== null && ex.prescribed_load_kg !== undefined && String(load) !== String(ex.prescribed_load_kg) ? `<small class="prescribed-load">prescrita: ${esc(ex.prescribed_load_kg)} kg</small>` : (num(ex.prescribed_load_kg) === null && num(ex.last_load_kg) !== null ? `<small class="prescribed-load">última carga: ${esc(ex.last_load_kg)} kg</small>` : "")}
        </div>
      </div>
      ${ex.notes ? `<div class="exercise-notes"><p>${esc(ex.notes)}</p></div>` : ""}
      ${ex.video_url && ex.gif_url ? `<div class="exercise-actions">${videoButton(ex)}</div>` : ""}
      ${renderSetControl(ex)}
    </div>
  </article>`;
}

function renderSetRpeModal() {
  const pending = state.session?.pendingRpe;
  if (!pending) return "";
  return `<div class="modal-back rpe-back" role="dialog" aria-modal="true" aria-labelledby="set-rpe-title">
    <div class="modal rpe-modal">
      <span class="badge red">${pending.adjusting ? "Ajustar esforço e reps" : "Série concluída"}</span>
      <h2 id="set-rpe-title">Como foi o esforço?</h2>
      <p>${esc(pending.exerciseName)} — série ${pending.setNumber}. Confira as repetições feitas e toque no esforço de 0 a 10.</p>
      <div class="reps-row">
        <label for="set-reps">Repetições feitas</label>
        <div class="loadbox compact-loadbox">
          <button type="button" class="stepper" data-action="reps-step" data-step="-1" aria-label="Diminuir repetições">−</button>
          <input id="set-reps" inputmode="numeric" value="${pending.reps ?? ""}" aria-label="Repetições feitas nesta série">
          <button type="button" class="stepper" data-action="reps-step" data-step="1" aria-label="Aumentar repetições">+</button>
        </div>
      </div>
      <div class="rpe rpe-large">
        ${Array.from({length:11},(_,r)=>
          `<button data-action="set-rpe" data-we="${pending.weId}" data-set="${pending.setNumber}" data-value="${r}" aria-label="Percepção de esforço ${r}">${r}</button>`
        ).join("")}
      </div>
      <div class="rpe-scale small muted"><span>0 = muito leve</span><span>10 = esforço máximo</span></div>
      ${pending.adjusting ? `<button type="button" class="btn ghost small" data-action="close-rpe">Manter como está</button>` : ""}
    </div>
  </div>`;
}

function renderSummary(summary) {
  return `<section class="summary student-snap-block" id="summary">
    <h2>Resumo da sessão</h2>
    <div class="grid two">
      <div class="card"><strong>Tempo total</strong><div class="clock">${fmtTime(summary.total_seconds)}</div></div>
      <div class="card"><strong>PSE da sessão</strong><div class="clock">${summary.session_rpe ?? "—"}/10</div></div>
    </div>
    <p>${summary.doneSets} séries concluídas em ${esc(summary.workoutName)}.</p>
    ${renderSummaryXp(summary)}
    ${summary.comment ? `<p><strong>Comentário:</strong> ${esc(summary.comment)}</p>` : ""}
    <div class="table-wrap"><table><thead><tr><th>Exercício</th><th>Série</th><th>Reps</th><th>Carga</th><th>Tempo</th><th>PSE</th></tr></thead>
    <tbody>${summary.rows.map(r=>`<tr><td>${esc(r.exercise)}</td><td>${r.set}</td><td>${r.reps ?? "—"}</td><td>${r.load ?? "—"} kg</td><td>${fmtTime(r.duration)}</td><td>${r.rpe ?? "—"}</td></tr>`).join("")}</tbody></table></div>
  </section>`;
}


/* Bonequinho TE evoluindo (decisão final 02/01/2027: "Volta pros
   bonecos"; coração descartado): cinza anatômico, short preto e
   músculos vermelhos, mais treinado a cada nível 1–10. Acima do 10
   mantém a forma máxima Elite TE. Só visual, sem dado novo. */
function dollLevelArt(level, extraClass = "") {
  const s = gamDollStage(level);
  const m = s.muscle, flex = s.flex;
  const lerp = (a, b) => a + (b - a) * m;
  const mix = (a, b) => a + (b - a) * flex;
  const n = (v) => Math.round(v * 10) / 10;
  const cx = 90, base = 198, height = lerp(132, 150);
  const hipY = base - height * 0.46, shoY = base - height * 0.82;
  const headR = lerp(12, 13.5), headCy = shoY - headR - lerp(5, 8);
  const shoW = lerp(22, 42), waistW = lerp(15, 21), hipW = lerp(17, 24);
  const thigh = lerp(11, 24), calf = lerp(8, 16);
  const upper = lerp(9, 25), fore = lerp(7, 18);
  const muscleCls = m > 0.3 ? "doll-muscle" : "doll-pec-gray";
  const aura = s.aura ? `<g class="doll-aura" aria-hidden="true">
    <ellipse cx="${cx}" cy="108" rx="${n(48 + m * 24)}" ry="${n(62 + m * 28)}"/>
    ${Array.from({length: 12}, (_, i) => {
      const a = i * Math.PI / 6, r1 = 48 + m * 18, r2 = 68 + m * 26;
      return `<line x1="${n(cx + Math.cos(a) * r1)}" y1="${n(108 + Math.sin(a) * r1 * 1.12)}" x2="${n(cx + Math.cos(a) * r2)}" y2="${n(108 + Math.sin(a) * r2 * 1.12)}"/>`;
    }).join("")}</g>` : "";
  const legs = [-1, 1].map((sgn) => {
    const hip = [cx + sgn * hipW * 0.55, hipY];
    const knee = [cx + sgn * lerp(14, 27), base - height * 0.24];
    const ankle = [cx + sgn * lerp(16, 31), base - 6];
    const quad = m > 0.35 ? `<ellipse class="doll-muscle" cx="${n((hip[0] + knee[0]) / 2)}" cy="${n((hip[1] + knee[1]) / 2)}" rx="${n(thigh * 0.3)}" ry="${n(thigh * 0.48)}"/>` : "";
    return `<line class="doll-limb" x1="${n(hip[0])}" y1="${n(hip[1])}" x2="${n(knee[0])}" y2="${n(knee[1])}" stroke-width="${n(thigh)}"/>${quad}
      <line class="doll-limb" x1="${n(knee[0])}" y1="${n(knee[1])}" x2="${n(ankle[0])}" y2="${n(ankle[1])}" stroke-width="${n(calf)}"/>
      <rect class="doll-foot" x="${n(ankle[0] - 7)}" y="${base - 7}" width="19" height="7" rx="3"/>`;
  }).join("");
  const pecR = lerp(6, 16), pecY = shoY + lerp(12, 19);
  const pecs = [-1, 1].map((sgn) =>
    `<ellipse class="${muscleCls}" cx="${n(cx + sgn * lerp(9, 19))}" cy="${n(pecY)}" rx="${n(pecR)}" ry="${n(pecR * 0.72)}"/>`).join("");
  const abs = m > 0.25 ? `<g class="doll-abs">${[0, 1, 2].map((i) => {
      const y = pecY + pecR * 0.85 + 7 + i * 10;
      return y < hipY - 5 ? `<line x1="${n(cx - waistW * 0.62)}" y1="${n(y)}" x2="${n(cx + waistW * 0.62)}" y2="${n(y)}"/>` : "";
    }).join("")}<line x1="${cx}" y1="${n(pecY + pecR * 0.7)}" x2="${cx}" y2="${n(hipY - 3)}"/></g>` : "";
  const arms = [-1, 1].map((sgn) => {
    const sho = [cx + sgn * shoW, shoY + 6];
    const elbow = [mix(cx + sgn * (shoW + 8), cx + sgn * (shoW + 29)),
      mix(shoY + height * 0.3, shoY - 3)];
    const fist = [mix(cx + sgn * (shoW + 10), cx + sgn * (shoW + 14)),
      mix(hipY + 13, shoY - 44)];
    const deltR = lerp(7, 17);
    const biceps = m > 0.3 && flex > 0.25
      ? `<ellipse class="doll-muscle" cx="${n((sho[0] + elbow[0]) / 2)}" cy="${n((sho[1] + elbow[1]) / 2 - 4)}" rx="${n(upper * 0.42)}" ry="${n(upper * 0.42)}"/>` : "";
    return `<line class="doll-limb" x1="${n(sho[0])}" y1="${n(sho[1])}" x2="${n(elbow[0])}" y2="${n(elbow[1])}" stroke-width="${n(upper)}"/>${biceps}
      <line class="doll-limb" x1="${n(elbow[0])}" y1="${n(elbow[1])}" x2="${n(fist[0])}" y2="${n(fist[1])}" stroke-width="${n(fore)}"/>
      <circle class="${muscleCls}" cx="${n(sho[0])}" cy="${n(sho[1])}" r="${n(deltR)}"/>
      <circle class="doll-fist" cx="${n(fist[0])}" cy="${n(fist[1])}" r="${n(lerp(6, 9))}"/>`;
  }).join("");
  const medal = s.medal ? `<g class="doll-medal medal-${s.medal}" aria-hidden="true">
    <polygon points="${cx - 9},${n(hipY - 18)} ${cx - 2},${n(hipY - 13)} ${cx - 6},${n(hipY + 4)} ${cx - 14},${n(hipY - 2)}"/>
    <polygon points="${cx + 9},${n(hipY - 18)} ${cx + 2},${n(hipY - 13)} ${cx + 6},${n(hipY + 4)} ${cx + 14},${n(hipY - 2)}"/>
    <circle cx="${cx}" cy="${n(hipY - 16)}" r="13"/><circle class="doll-medal-inner" cx="${cx}" cy="${n(hipY - 16)}" r="9"/>
    <text x="${cx}" y="${n(hipY - 11)}" text-anchor="middle">${s.visualLevel}</text></g>` : "";
  const crown = s.crown ? `<g class="doll-crown" aria-hidden="true">
    <polygon points="${cx - 19},${n(headCy - headR - 2)} ${cx - 22},${n(headCy - headR - 20)} ${cx - 9},${n(headCy - headR - 9)} ${cx},${n(headCy - headR - 25)} ${cx + 9},${n(headCy - headR - 9)} ${cx + 22},${n(headCy - headR - 20)} ${cx + 19},${n(headCy - headR - 2)}"/>
    <rect x="${cx - 20}" y="${n(headCy - headR - 3)}" width="40" height="7" rx="3"/>
    ${[-13, 0, 13].map((dx) => `<circle class="doll-gem" cx="${cx + dx}" cy="${n(headCy - headR)}" r="2.6"/>`).join("")}</g>` : "";
  const trapW = lerp(7, 21);
  return `<svg class="doll-level-art level-${s.visualLevel}${s.elite ? " elite" : ""} ${extraClass}"
    viewBox="0 0 180 210" role="img" aria-label="Bonequinho TE mais treinado, nível ${s.level}"
    data-doll-level="${s.visualLevel}" data-muscle="${s.muscle}" data-flex="${s.flex}">
    ${aura}<ellipse class="doll-shadow" cx="${cx}" cy="200" rx="${n(lerp(38, 62))}" ry="6"/>
    <g class="doll-body">${legs}
      <polygon class="doll-torso" points="${n(cx - shoW)},${n(shoY)} ${n(cx + shoW)},${n(shoY)} ${n(cx + waistW)},${n(hipY)} ${n(cx - waistW)},${n(hipY)}"/>
      ${pecs}${abs}
      <polygon class="doll-shorts" points="${n(cx - hipW)},${n(hipY - 8)} ${n(cx + hipW)},${n(hipY - 8)} ${n(cx + hipW + 4)},${n(hipY + 25)} ${cx + 7},${n(hipY + 25)} ${cx},${n(hipY + 11)} ${cx - 7},${n(hipY + 25)} ${n(cx - hipW - 4)},${n(hipY + 25)}"/>
      <line class="doll-waistband" x1="${n(cx - hipW)}" y1="${n(hipY - 8)}" x2="${n(cx + hipW)}" y2="${n(hipY - 8)}"/>
      ${arms}
      <polygon class="doll-trap" points="${n(cx - trapW)},${n(shoY + 4)} ${n(cx + trapW)},${n(shoY + 4)} ${cx + 8},${n(headCy + headR - 2)} ${cx - 8},${n(headCy + headR - 2)}"/>
      <circle class="doll-head" cx="${cx}" cy="${n(headCy)}" r="${n(headR)}"/>
      <g class="doll-face"><circle cx="${cx - 5}" cy="${n(headCy - 2)}" r="1.7"/><circle cx="${cx + 5}" cy="${n(headCy - 2)}" r="1.7"/>
      <path d="M${cx - 8} ${n(headCy - 6)} L${cx - 2} ${n(headCy - 7)} M${cx + 8} ${n(headCy - 6)} L${cx + 2} ${n(headCy - 7)}"/>
      ${flex > 0.6 ? `<path d="M${cx - 6} ${n(headCy + 4)} Q${cx} ${n(headCy + 10)} ${cx + 6} ${n(headCy + 4)}"/>`
        : `<path d="M${cx - 4} ${n(headCy + 7)} L${cx + 4} ${n(headCy + 7)}"/>`}</g>
      ${medal}${crown}</g>
  </svg>`;
}
/* Card de gamificação na capa do aluno (só na capa, nunca no treino). */
function renderGamificationCard() {
  const g = state.gamification.data;
  if (!g) return "";
  const dayLabels = ["S", "T", "Q", "Q", "S", "S", "D"];
  const trained = new Set(g.currentWeekDayKeys);
  const dots = dayLabels.map((label, i) => {
    const key = gamAddDays(g.currentMonday, i);
    const cls = trained.has(key) ? "done" : key === g.todayKey ? "today" : "";
    return `<span class="gam-dot ${cls}" aria-label="${label}${trained.has(key) ? " treinado" : ""}">${label}</span>`;
  }).join("");
  return `<section class="card gam-card" aria-label="Teu progresso: nível ${g.level}, ${esc(g.title)}">
    <div class="gam-head">
      <div class="gam-level"><span class="gam-kicker">Teu nível</span><strong>Nível ${g.level}</strong><span class="gam-title">${esc(g.title)}</span></div>
      ${dollLevelArt(g.level, "gam-doll")}
      <div class="gam-streak" aria-label="${g.streak} ${g.streak === 1 ? "semana" : "semanas"} de sequência"><span>🔥 ${g.streak} ${g.streak === 1 ? "semana" : "semanas"}</span><span>de sequência</span></div>
    </div>
    <div class="progress gam-progress" role="progressbar" aria-label="${g.xp} pontos, faltam ${g.xpToNext} pontos para o nível ${g.nextLevel}" aria-valuemin="${g.levelXp}" aria-valuemax="${g.nextLevelXp}" aria-valuenow="${g.xp}"><div style="width:${g.progressPct}%"></div></div>
    <p class="gam-xp-line"><span><strong>${g.xp} pontos</strong></span><span>faltam ${g.xpToNext} pontos pro nível ${g.nextLevel}</span>${g.frequency ? `<span>semana: ${g.currentWeekDays}/${g.frequency} treinos${g.weekClosedNow ? " ✓ meta fechada" : ""}</span>` : ""}</p>
    <div class="gam-week" aria-hidden="true">${dots}</div>
  </section>`;
}
function renderSummaryXp(summary) {
  const gam = summary.gamification;
  if (!gam) return "";
  if (gam.xpGain > 0) {
    return `<div class="gam-summary" role="status">
      <strong>+${gam.xpGain} pontos</strong>${gam.weekBonus ? " · semana fechada, bônus incluído 🎉" : ""}
      ${gam.levelUp ? `<div class="gam-levelup">⭐ Nível subiu! Agora és nível ${gam.level} · ${esc(gam.title)}</div>` : ""}
      <div class="small gam-summary-line"><span>Total ${gam.xp} pontos</span><span>faltam ${gam.xpToNext} pontos pro nível ${gam.nextLevel}</span>${gam.streak ? `<span>🔥 ${gam.streak} ${gam.streak === 1 ? "semana" : "semanas"} de sequência</span>` : ""}</div>
    </div>`;
  }
  return `<p class="muted small">${summary.total_seconds < GAM_MIN_SECONDS
    ? "Sessão registrada. Treinos de 10 minutos ou mais contam pontos."
    : "Sessão registrada. Os pontos de hoje já estavam contados — constância é o que conta."}</p>`;
}
/* Animação +pontos TE (aprovada 02/01/2027, referência jogos/+XP):
   selo com halter estoura no centro, flutua subindo e some em ~2,5 s;
   subir de nível ganha o bonequinho mais treinado do nível novo
   (evoluções 1–10) num selo maior depois. pointer-events:none —
   nunca bloqueia o toque. "Reduzir movimento": selo parado breve. */
function showPointsGain(before, after) {
  const diff = gamGainBreakdown(before, after);
  if (!diff.gain || typeof document === "undefined") return false;
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const dumbbell = `<svg class="points-dumbbell" viewBox="0 0 64 24" aria-hidden="true"><rect x="2" y="7" width="7" height="10" rx="2"/><rect x="11" y="4" width="7" height="16" rx="2"/><rect x="18" y="10" width="28" height="4"/><rect x="46" y="4" width="7" height="16" rx="2"/><rect x="55" y="7" width="7" height="10" rx="2"/></svg>`;
  const seal = (cls, main, sub, art = dumbbell) => {
    const el = document.createElement("div");
    el.className = `points-gain ${cls}${reduced ? " reduced" : ""}`;
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.innerHTML = `<div class="points-gain-seal">${art}
      <strong>${main}</strong>${sub ? `<span>${sub}</span>` : ""}
      ${reduced ? "" : `<i class="spark s1"></i><i class="spark s2"></i><i class="spark s3"></i><i class="spark s4"></i><i class="spark s5"></i><i class="spark s6"></i>`}
      </div>`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), reduced ? 1600 : cls ? 3700 : 2600);
  };
  const sub = diff.parts.length > 1
    ? diff.parts.map(part => `${part.label} +${part.points}`).join(" · ")
    : diff.parts[0]?.label || "";
  seal("", `+${diff.gain} PONTOS TE`, sub);
  if (diff.levelUp) {
    setTimeout(() => seal("level-up", `NÍVEL ${diff.level}!`,
      `${esc(diff.title || "")} · novo título`,
      dollLevelArt(diff.level, "level-up-doll")), reduced ? 1700 : 2400);
  }
  return true;
}
/* Último estado de pontos visto neste aparelho: ganho que chegou fora
   da sessão (ex.: reavaliação +150 lançada pelo Tiago) anima ao entrar. */
function gamSeenKey() {
  return `te_gam_seen_${state.portal?.student?.id || "aluno"}`;
}
function gamReadSeen() {
  try { return JSON.parse(localStorage.getItem(gamSeenKey()) || "null"); }
  catch (_) { return null; }
}
function gamStoreSeen(g) {
  if (!g) return;
  try {
    localStorage.setItem(gamSeenKey(), JSON.stringify(
      {xp: g.xp, level: g.level, title: g.title, breakdown: g.breakdown}));
  } catch (_) {}
}

/* Carrega e calcula a gamificação do aluno logado. Falha (ex.:
   migração 24 ainda não rodada) = sem card, sem travar o portal. */
async function loadGamification(celebrateOffline = false) {
  try {
    let input;
    if (BACKEND) {
      const {data, error} = await sb.rpc("student_get_gamification",
        {p_access_code: state.accessCode});
      if (error) throw error;
      input = {
        sessions: data?.sessions || [],
        assessmentDates: data?.assessment_dates || [],
        checkinDates: data?.checkin_dates || [],
        weeklyFrequency: data?.weekly_frequency ?? null,
        activeWorkouts: data?.active_workouts ?? state.portal?.workouts?.length ?? 0
      };
    } else {
      const studentId = state.portal?.student?.id;
      const workoutById = Object.fromEntries((demoDb.workouts || []).map(w => [w.id, w]));
      const file = (demoDb.studentFiles || []).find(f => f.student_id === studentId);
      input = {
        sessions: (demoDb.sessions || []).filter(x => x.student_id === studentId)
          .map(x => ({...x, microcycle_key: gamMicrocycleKey(workoutById[x.workout_id])})),
        assessmentDates: (demoDb.assessments || [])
          .filter(a => a.student_id === studentId).map(a => a.assessed_on),
        checkinDates: (demoDb.recoveryCheckins || [])
          .filter(c => c.student_id === studentId).map(c => c.week_start),
        weeklyFrequency: file?.weekly_frequency ?? null,
        activeWorkouts: state.portal?.workouts?.length ?? 0
      };
    }
    const seenBefore = celebrateOffline ? gamReadSeen() : null;
    state.gamification = {status: "ready", data: computeGamification(input)};
    gamStoreSeen(state.gamification.data);
    if (seenBefore && state.gamification.data.xp > (seenBefore.xp || 0)) {
      const before = seenBefore, after = state.gamification.data;
      setTimeout(() => showPointsGain(before, after), 450);
    }
  } catch (_) {
    state.gamification = {status: "error", data: null};
  }
  return state.gamification.data;
}

/* Check-in de recuperação em pop-up (aprovado 02/01/2027): aparece só
   a partir da segunda semana de treino e depois a cada 7 dias da última
   resposta (recoveryCheckinDue), para avaliar a recuperação. 5 itens
   1–5 (1 = pior, 5 = melhor), +30 pontos por resposta, "Responder
   depois" adia para o dia seguinte. Fora do pop-up fica só o selo
   compacto de feito quando a semana já foi respondida. Aluno não vê
   carga interna nem selo de atenção. */
function recoveryAnchorDay() {
  const candidates = [state.gamification.data?.firstSessionDay,
    ...(state.portal?.workouts || []).map(w =>
      String(w.microcycle_starts_on || "").slice(0, 10))]
    .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""))).sort();
  return candidates[0] || null;
}
function recoveryPopupDue() {
  const r = state.recovery;
  if (!r || r.status !== "ready" || state.session?.pendingRpe) return false;
  const lastDay = r.last?.created_at ? gamDayKey(r.last.created_at)
    : String(r.last?.week_start || "").slice(0, 10) || null;
  return recoveryCheckinDue({
    anchorDay: recoveryAnchorDay(),
    todayKey: gamDayKey(new Date().toISOString()),
    lastCheckinDay: lastDay,
    snoozedUntilDay: r.snoozeDay || null
  });
}
function renderRecoveryCard() {
  const r = state.recovery;
  if (!r || r.status !== "ready" || !r.current) return "";
  return `<section class="card recovery-card" aria-label="Check-in da semana feito">
    <div class="row spread"><strong>Check-in da semana ✓</strong>
    <span class="badge green">+30 pontos</span></div>
    <p class="small muted">Recuperação registrada. O próximo pop-up vem em 7 dias — constância é o que conta.</p>
  </section>`;
}
function renderRecoveryPopup() {
  const r = state.recovery;
  if (!recoveryPopupDue()) return "";
  const item = (it) => `<div class="recovery-item">
      <span>${it.label}</span>
      <div class="rpe recovery-scale" role="group" aria-label="${it.label} de 1 a 5">
        ${[1,2,3,4,5].map(v => `<button type="button" data-action="recovery-item"
          data-key="${it.key}" data-value="${v}"
          class="${r.draft[it.key] === v ? "selected" : ""}"
          aria-label="${it.label}: ${v} de 5">${v}</button>`).join("")}
      </div>
    </div>`;
  return `<div class="modal-back recovery-back" role="dialog" aria-modal="true" aria-labelledby="recovery-title">
    <div class="modal recovery-modal">
      <div class="row spread"><span class="badge red">Check-in da semana</span>
      <span class="badge">+30 pontos</span></div>
      <h2 id="recovery-title">Como está sua recuperação?</h2>
      <p class="small muted">1 = pior, 5 = melhor. Leva 30 segundos e ajuda o Tiago a ajustar teu treino.</p>
      ${MON_RECOVERY_ITEMS.map(item).join("")}
      <label for="recovery-comment">Algo a contar pro Tiago? (opcional)</label>
      <input id="recovery-comment" value="${esc(r.comment)}" placeholder="Ex.: dormi mal por causa do trabalho">
      <button type="button" class="btn red recovery-submit" data-action="recovery-submit"
        ${r.busy ? "disabled" : ""}>${r.busy ? "Enviando..." : "Enviar check-in +30 pts"}</button>
      <button type="button" class="btn ghost recovery-postpone" data-action="recovery-postpone"
        ${r.busy ? "disabled" : ""}>Responder depois</button>
    </div>
  </div>`;
}
function recoverySnoozeKey() {
  return `te_recovery_snooze_${state.portal?.student?.id || "aluno"}`;
}
async function loadRecovery() {
  try {
    if (BACKEND) {
      const {data, error} = await sb.rpc("student_get_recovery_checkin",
        {p_access_code: state.accessCode});
      if (error) throw error;
      state.recovery = {status: "ready", current: data?.current || null,
        last: data?.last || null, draft: {}, comment: "", busy: false,
        snoozeDay: localStorage.getItem(recoverySnoozeKey()) || ""};
    } else {
      const studentId = state.portal?.student?.id;
      const monday = gamWeekMonday(gamDayKey(new Date().toISOString()));
      const rows = (demoDb.recoveryCheckins || [])
        .filter(c => c.student_id === studentId)
        .sort((a, b) => String(b.week_start).localeCompare(String(a.week_start)));
      state.recovery = {status: "ready",
        current: rows.find(c => c.week_start === monday) || null,
        last: rows[0] || null, draft: {}, comment: "", busy: false,
        snoozeDay: localStorage.getItem(recoverySnoozeKey()) || ""};
    }
  } catch (_) {
    state.recovery = {status: "error", current: null, last: null,
      draft: {}, comment: "", busy: false, snoozeDay: ""};
  }
}
async function submitRecovery() {
  const r = state.recovery;
  const missing = MON_RECOVERY_ITEMS.filter(i => !r.draft[i.key]);
  if (missing.length) {
    return toast(`Falta responder: ${missing.map(i => i.label.toLowerCase()).join(", ")}.`);
  }
  r.comment = document.querySelector("#recovery-comment")?.value.trim() || "";
  r.busy = true; render();
  try {
    let first = true;
    if (BACKEND) {
      const {data, error} = await sb.rpc("student_submit_recovery_checkin", {
        p_access_code: state.accessCode,
        p_energy: r.draft.energy, p_sleep: r.draft.sleep,
        p_soreness: r.draft.soreness, p_stress: r.draft.stress,
        p_mood: r.draft.mood, p_comment: r.comment || null
      });
      if (error) throw error;
      first = data?.first_of_week !== false;
      state.recovery.current = data;
    } else {
      const monday = gamWeekMonday(gamDayKey(new Date().toISOString()));
      demoDb.recoveryCheckins = demoDb.recoveryCheckins || [];
      const existing = demoDb.recoveryCheckins.find(c =>
        c.student_id === state.portal.student.id && c.week_start === monday);
      const record = {id: existing?.id || uid(),
        student_id: state.portal.student.id, week_start: monday,
        ...r.draft, comment: r.comment || null,
        created_at: new Date().toISOString()};
      first = !existing;
      if (existing) Object.assign(existing, record);
      else demoDb.recoveryCheckins.push(record);
      saveDemoDb();
      state.recovery.current = record;
    }
    state.recovery.last = state.recovery.current;
    state.recovery.snoozeDay = "";
    try { localStorage.removeItem(recoverySnoozeKey()); } catch (_) {}
    const gamBeforeCheckin = state.gamification.data;
    const gamAfterCheckin = await loadGamification();
    toast(first ? "Check-in enviado. +30 pontos 🎉" : "Check-in atualizado.");
    if (first) showPointsGain(gamBeforeCheckin, gamAfterCheckin);
  } catch (e) {
    toast(e.message || "Não foi possível enviar o check-in.");
  } finally {
    state.recovery.busy = false; render();
  }
}
function gamMicrocycleKey(workout) {
  if (!workout) return "sem-microciclo";
  const name = workout.microcycle_name || "";
  const starts = String(workout.microcycle_starts_on || "").slice(0, 10);
  return name || starts ? `${starts}|${name}` : "sem-microciclo";
}
/* Painel: nível/sequência por aluno com os dados já carregados. */
function gamificationForEntry(entry) {
  if (!entry?.studentId || !state.adminData) return null;
  const workoutById = Object.fromEntries((state.adminData.workouts || []).map(w => [w.id, w]));
  return computeGamification({
    sessions: (state.adminData.sessions || [])
      .filter(x => String(x.student_id) === String(entry.studentId))
      .map(x => ({...x, microcycle_key: gamMicrocycleKey(workoutById[x.workout_id])})),
    assessmentDates: entryRows(entry, state.adminData.assessments || [])
      .map(a => a.assessed_on),
    checkinDates: (state.adminData.recoveryCheckins || [])
      .filter(c => String(c.student_id) === String(entry.studentId))
      .map(c => c.week_start),
    weeklyFrequency: entry.file?.weekly_frequency ?? null,
    activeWorkouts: (state.adminData.workouts || [])
      .filter(w => String(w.student_id) === String(entry.studentId) && w.active).length
  });
}

/* GAMIFICATION-START — funções puras (sem DOM) da gamificação MVP
   (esboço aprovado 30/12/2026, testes em tests/gamificacao.test.mjs).
   XP só sobe, nunca pune: treino concluído 100 (máx. 1/dia, sessão
   finished de 10+ min), semana fechada +50, reavaliação 150 (por data
   distinta), check-in 30 (fonte ainda não existe: fase 2, entra vazio),
   primeiro treino de cada microciclo/ficha nova +20. Sem XP por
   carga/PSE/tempo. Sequência = semanas seguidas (seg–dom, fuso
   America/Sao_Paulo) batendo a frequência; semana atual ainda aberta
   não quebra a sequência. Sem ranking entre alunos. */
const GAM_XP = {workout: 100, week: 50, assessment: 150, checkin: 30, newCycle: 20};
const GAM_MIN_SECONDS = 600;
const GAM_LEVELS = [
  {level: 1, xp: 0, title: "Iniciante TE"},
  {level: 2, xp: 300, title: "Iniciante TE"},
  {level: 3, xp: 700, title: "Iniciante TE"},
  {level: 4, xp: 1200, title: "Iniciante TE"},
  {level: 5, xp: 1800, title: "Constante"},
  {level: 6, xp: 2600, title: "Constante"},
  {level: 7, xp: 3600, title: "Constante"},
  {level: 8, xp: 4800, title: "Forte"},
  {level: 9, xp: 6200, title: "Forte"},
  {level: 10, xp: 8000, title: "Elite TE"}
];
function gamLevelForXp(xp) {
  const total = Math.max(0, Number(xp) || 0);
  let current = GAM_LEVELS[0], next = null;
  for (const row of GAM_LEVELS) {
    if (total >= row.xp) current = row;
    else { next = row; break; }
  }
  if (!next) { /* depois do 10: +2.000 XP por nível, Elite TE */
    const extra = Math.floor((total - 8000) / 2000);
    current = {level: 10 + extra, xp: 8000 + extra * 2000, title: "Elite TE"};
    next = {level: current.level + 1, xp: current.xp + 2000, title: "Elite TE"};
  }
  const span = next.xp - current.xp;
  return {
    level: current.level, title: current.title,
    levelXp: current.xp, nextLevel: next.level, nextLevelXp: next.xp,
    xpToNext: next.xp - total,
    progressPct: span > 0 ? Math.min(100, Math.round((total - current.xp) / span * 100)) : 100
  };
}
/* Dia civil em America/Sao_Paulo (YYYY-MM-DD) de um instante ISO. */
function gamDayKey(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(d);
  const get = (t) => parts.find(p => p.type === t)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
/* Segunda-feira (YYYY-MM-DD) da semana de um dia civil. */
function gamWeekMonday(dayKey) {
  const [y, m, d] = String(dayKey).split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const dow = (date.getUTCDay() + 6) % 7; /* seg=0 ... dom=6 */
  date.setUTCDate(date.getUTCDate() - dow);
  return date.toISOString().slice(0, 10);
}
function gamAddDays(dayKey, days) {
  const [y, m, d] = String(dayKey).split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}
/* sessions: [{started_at,total_seconds,status,microcycle_key}]
   assessmentDates/checkinDates: ["YYYY-MM-DD"] (ou ISO).
   weeklyFrequency: ficha (1–7) ou null; activeWorkouts: nº de treinos
   ativos (fallback de frequência). now: Date (testável). */
function computeGamification(input = {}) {
  const sessions = Array.isArray(input.sessions) ? input.sessions : [];
  const freqRaw = Number(input.weeklyFrequency) ||
    Number(input.activeWorkouts) || 0;
  const frequency = freqRaw >= 1 && freqRaw <= 7 ? Math.round(freqRaw) : null;

  const qualifying = sessions
    .filter(s => s && s.status === "finished" &&
      Number(s.total_seconds) >= GAM_MIN_SECONDS && gamDayKey(s.started_at))
    .map(s => ({day: gamDayKey(s.started_at), cycle: s.microcycle_key || "sem-microciclo",
      started: String(s.started_at)}))
    .sort((a, b) => a.started.localeCompare(b.started));
  /* 1 treino valendo XP por dia (o primeiro do dia). */
  const byDay = new Map();
  for (const s of qualifying) if (!byDay.has(s.day)) byDay.set(s.day, s);
  const days = [...byDay.values()];
  const cycles = new Set(days.map(s => s.cycle));

  const weekDays = new Map(); /* segunda -> Set de dias */
  for (const s of days) {
    const monday = gamWeekMonday(s.day);
    if (!weekDays.has(monday)) weekDays.set(monday, new Set());
    weekDays.get(monday).add(s.day);
  }
  const closedWeeks = frequency
    ? [...weekDays.entries()].filter(([, set]) => set.size >= frequency)
        .map(([monday]) => monday).sort()
    : [];

  /* Primeiro treino finalizado (qualquer duração): âncora da segunda
     semana para o pop-up de check-in de recuperação. */
  const firstSessionDay = sessions
    .filter(s => s && s.status === "finished" && gamDayKey(s.started_at))
    .map(s => gamDayKey(s.started_at)).sort()[0] || null;
  const todayKey = gamDayKey((input.now || new Date()).toISOString());
  const currentMonday = gamWeekMonday(todayKey);
  let seq = 0, bestStreak = 0, run = 0, prev = null;
  for (const monday of closedWeeks) {
    run = prev && gamAddDays(prev, 7) === monday ? run + 1 : 1;
    bestStreak = Math.max(bestStreak, run);
    prev = monday;
  }
  /* Sequência atual: termina nesta semana (se já fechou) ou na passada
     (semana aberta não quebra); mais antigo que isso, zerou em silêncio. */
  if (closedWeeks.length) {
    const last = closedWeeks[closedWeeks.length - 1];
    if (last === currentMonday || last === gamAddDays(currentMonday, -7)) {
      seq = 1;
      for (let i = closedWeeks.length - 2; i >= 0; i--) {
        if (gamAddDays(closedWeeks[i], 7) === closedWeeks[i + 1]) seq++;
        else break;
      }
    }
  }

  const distinctDates = (list) => new Set((Array.isArray(list) ? list : [])
    .map(v => /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : gamDayKey(v))
    .filter(Boolean)).size;
  const breakdown = {
    workouts: days.length * GAM_XP.workout,
    weeks: closedWeeks.length * GAM_XP.week,
    assessments: distinctDates(input.assessmentDates) * GAM_XP.assessment,
    checkins: distinctDates(input.checkinDates) * GAM_XP.checkin,
    newCycles: cycles.size * GAM_XP.newCycle
  };
  const xp = Object.values(breakdown).reduce((a, b) => a + b, 0);
  const currentWeekSet = weekDays.get(currentMonday) || new Set();
  return {
    xp, ...gamLevelForXp(xp), breakdown, frequency,
    totalWorkouts: days.length, weeksClosed: closedWeeks.length,
    streak: seq, bestStreak,
    currentWeekDays: currentWeekSet.size,
    currentWeekDayKeys: [...currentWeekSet].sort(),
    currentMonday, todayKey, firstSessionDay,
    weekClosedNow: closedWeeks.includes(currentMonday)
  };
}
/* Diff de pontos entre dois estados (animação +pontos aprovada
   02/01/2027): partes positivas por fonte, nunca negativo. */
const GAM_GAIN_LABELS = {workouts: "Treino", weeks: "Semana fechada",
  newCycles: "Ficha nova", assessments: "Reavaliação", checkins: "Check-in"};
function gamGainBreakdown(before, after) {
  if (!after) return {gain: 0, parts: [], levelUp: false};
  const parts = Object.keys(GAM_GAIN_LABELS).map(key => ({
    key, label: GAM_GAIN_LABELS[key],
    points: Math.max(0, (after.breakdown?.[key] || 0) -
      (before?.breakdown?.[key] || 0))
  })).filter(part => part.points > 0);
  const gain = parts.reduce((a, part) => a + part.points, 0);
  return {gain, parts,
    levelUp: Boolean(before) && after.level > (before.level || 1),
    level: after.level, title: after.title};
}
/* Estágio visual do bonequinho por nível (1–10; acima do 10 mantém
   a forma máxima Elite TE): massa e pose de força sobem em degraus,
   aura a partir do 5, medalha bronze/prata/ouro nos 8/9/10 e coroa
   no Elite. Mesmos valores da folha de evoluções aprovada. */
function gamDollStage(level) {
  const lvl = Math.max(1, Math.round(Number(level) || 1));
  const v = Math.min(10, lvl);
  const muscle = [0, 0.08, 0.17, 0.27, 0.4, 0.52, 0.64, 0.77, 0.89, 1][v - 1];
  const flex = [0, 0, 0.05, 0.12, 0.32, 0.48, 0.62, 0.8, 0.92, 1][v - 1];
  return {
    level: lvl, visualLevel: v, elite: v >= 10,
    title: GAM_LEVELS[v - 1].title, muscle, flex,
    aura: v >= 5, crown: v >= 10,
    medal: v === 8 ? "bronze" : v === 9 ? "silver" : v >= 10 ? "gold" : null
  };
}
/* GAMIFICATION-END */

/* MONITORING-START — funções puras (sem DOM) do monitoramento
   (esboço aprovado 31/12/2026, opção B reps reais; testes em
   tests/monitoramento.test.mjs). Base Scott et al. 2016: volume de
   carga (reps reais × kg), carga interna (PSE da sessão × duração
   em min = UA) e recuperação (check-in semanal 5 itens 1–5).
   Selo de atenção = indicador com motivo, nunca diagnóstico:
   carga interna da semana >20% acima da anterior E algum item do
   check-in mais recente (semana atual ou anterior) ≤2. Aluno não
   vê carga interna nem selo — só o check-in. */
const MON_RECOVERY_ITEMS = [
  {key: "energy", label: "Energia", low: "energia baixa"},
  {key: "sleep", label: "Sono", low: "sono ruim"},
  {key: "soreness", label: "Dor muscular", low: "muita dor muscular"},
  {key: "stress", label: "Estresse", low: "estresse alto"},
  {key: "mood", label: "Humor", low: "humor baixo"}
];
/* Reps pré-preenchidas a partir da faixa prescrita: "8-12" → 10,
   "12" → 12, "8 a 12" → 10; sem número (tempo/AMRAP) → null. */
function monPrescribedReps(reps) {
  const nums = String(reps ?? "").match(/\d+/g)?.map(Number)
    .filter(n => n > 0 && n <= 200) || [];
  if (!nums.length) return null;
  if (nums.length >= 2) return Math.round((nums[0] + nums[1]) / 2);
  return nums[0];
}
function monRecoveryIndex(checkin) {
  if (!checkin) return null;
  const vals = MON_RECOVERY_ITEMS.map(i => Number(checkin[i.key]))
    .filter(v => v >= 1 && v <= 5);
  if (vals.length !== MON_RECOVERY_ITEMS.length) return null;
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.round(((avg - 1) / 4) * 100) / 10;
}
/* sessions: [{id,started_at,total_seconds,session_rpe,status}]
   setLogs: [{session_id,load_kg,reps_done}]
   checkins: [{week_start,energy,sleep,soreness,stress,mood,comment}]
   now: Date (testável). Semanas seg–dom America/Sao_Paulo. */
function computeMonitoring(input = {}) {
  const sessions = (Array.isArray(input.sessions) ? input.sessions : [])
    .filter(s => s && s.status === "finished" && gamDayKey(s.started_at));
  const setLogs = Array.isArray(input.setLogs) ? input.setLogs : [];
  const checkins = (Array.isArray(input.checkins) ? input.checkins : [])
    .filter(c => c && /^\d{4}-\d{2}-\d{2}$/.test(String(c.week_start || "")))
    .sort((a, b) => String(a.week_start).localeCompare(String(b.week_start)));
  const now = input.now instanceof Date ? input.now : new Date();
  const currentMonday = gamWeekMonday(gamDayKey(now.toISOString()));
  const mondays = [3, 2, 1, 0].map(n => gamAddDays(currentMonday, -7 * n));
  const sessionWeek = new Map(sessions.map(s =>
    [s.id, gamWeekMonday(gamDayKey(s.started_at))]));
  const weeks = mondays.map(monday => {
    const weekSessions = sessions.filter(s => sessionWeek.get(s.id) === monday);
    const ids = new Set(weekSessions.map(s => s.id));
    let volumeKg = 0, setsWithReps = 0, setsTotal = 0;
    for (const log of setLogs) {
      if (!ids.has(log.session_id)) continue;
      setsTotal++;
      const reps = Number(log.reps_done), load = Number(log.load_kg);
      if (Number.isFinite(reps) && reps >= 0 &&
          Number.isFinite(load) && load >= 0 && log.reps_done !== null &&
          log.reps_done !== undefined) {
        volumeKg += reps * load;
        setsWithReps++;
      }
    }
    const internalLoad = weekSessions.reduce((sum, s) => {
      const rpe = Number(s.session_rpe), secs = Number(s.total_seconds);
      return Number.isFinite(rpe) && Number.isFinite(secs) && secs > 0
        ? sum + rpe * (secs / 60) : sum;
    }, 0);
    const checkin = checkins.find(c => c.week_start === monday) || null;
    return {
      monday,
      sessions: weekSessions.length,
      volumeKg: Math.round(volumeKg),
      setsWithReps, setsTotal,
      internalLoad: Math.round(internalLoad),
      recoveryIndex: monRecoveryIndex(checkin),
      checkin
    };
  });
  const current = weeks[3], previous = weeks[2];
  const latestCheckin = [...checkins].reverse()
    .find(c => c.week_start >= previous.monday) || null;
  const lowItems = latestCheckin
    ? MON_RECOVERY_ITEMS.filter(i => Number(latestCheckin[i.key]) <= 2)
    : [];
  const loadJumpPct = previous.internalLoad > 0
    ? Math.round(((current.internalLoad - previous.internalLoad) /
        previous.internalLoad) * 100)
    : null;
  const attention = Boolean(loadJumpPct !== null && loadJumpPct > 20 &&
    lowItems.length);
  return {
    weeks, current, previous, currentMonday,
    latestCheckin,
    latestRecoveryIndex: monRecoveryIndex(latestCheckin),
    loadJumpPct,
    attention,
    attentionReason: attention
      ? `Carga interna +${loadJumpPct}% na semana e ` +
        lowItems.map(i => i.low).join(", ") +
        " no check-in — indicador para o Tiago avaliar, não é diagnóstico."
      : ""
  };
}
/* Pop-up de check-in (aprovado 02/01/2027): só a partir da segunda
   semana de treino (âncora + 7 dias) e depois a cada 7 dias da última
   resposta. "Responder depois" adia para o dia seguinte (snooze), sem
   repetir a cada abertura no mesmo dia. Dias civis YYYY-MM-DD
   (America/Sao_Paulo); comparação lexicográfica vale para ISO. */
function recoveryCheckinDue(input = {}) {
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(String(input.anchorDay || ""))
    ? input.anchorDay : null;
  const today = /^\d{4}-\d{2}-\d{2}$/.test(String(input.todayKey || ""))
    ? input.todayKey : null;
  if (!anchor || !today) return false;
  if (today < gamAddDays(anchor, 7)) return false;
  const last = /^\d{4}-\d{2}-\d{2}$/.test(String(input.lastCheckinDay || ""))
    ? input.lastCheckinDay : null;
  if (last && today < gamAddDays(last, 7)) return false;
  const snooze = /^\d{4}-\d{2}-\d{2}$/.test(String(input.snoozedUntilDay || ""))
    ? input.snoozedUntilDay : null;
  if (snooze && today <= snooze) return false;
  return true;
}
/* MONITORING-END */

/* ASSESSMENTS-START — funções puras (sem DOM) da aba Avaliações,
   testadas em tests/assessments.test.mjs. O portal lê a RPC
   student_get_assessments(p_access_code) de forma defensiva: aceita
   snake_case e variações razoáveis de nomes (pt/en), data/detalhes em
   jsonb (objeto ou texto JSON), perímetros/dobras como mapa ou lista,
   classificações com referência, testes de força/1RM, RML,
   flexibilidade, postural e fotos compartilhadas. O formato esperado
   está documentado no README ("Avaliações no app do aluno"). */
const ASSESS_EMPTY_MESSAGE = "Tuas avaliações aparecem aqui depois da primeira avaliação com o Tiago.";
const ASSESS_DISCLAIMER = "As classificações são um indicativo para o acompanhamento com o Tiago, não um diagnóstico.";

function aEsc(v) {
  return String(v ?? "").replace(/[&<>"]/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
  }[c]));
}
function aNum(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const m = /-?\d+(?:[.,]\d+)?/.exec(String(v).replace(/\s/g, ""));
  if (!m) return null;
  const n = Number(m[0].replace(",", "."));
  return Number.isFinite(n) ? n : null;
}
function aPick(obj, keys) {
  if (!obj || typeof obj !== "object") return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
  }
  return undefined;
}
function aParseJson(v) {
  if (typeof v !== "string") return v;
  try { return JSON.parse(v); } catch (_) { return null; }
}
function aNormKey(k) {
  return String(k || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}
const ASSESS_LABELS = {
  peso: "Peso", altura: "Altura", imc: "IMC", rcq: "RCQ",
  percentual_gordura: "% de gordura", gordura: "% de gordura",
  massa_magra: "Massa magra", massa_gorda: "Massa gorda",
  cintura: "Cintura", abdomen: "Abdômen", quadril: "Quadril",
  peito: "Peito", torax: "Tórax", pescoco: "Pescoço",
  braco: "Braço", braco_direito: "Braço direito", braco_esquerdo: "Braço esquerdo",
  antebraco: "Antebraço", coxa: "Coxa", coxa_direita: "Coxa direita",
  coxa_esquerda: "Coxa esquerda", panturrilha: "Panturrilha",
  panturrilha_direita: "Panturrilha direita", panturrilha_esquerda: "Panturrilha esquerda",
  ombros: "Ombros", gluteos: "Glúteos",
  triceps: "Tríceps", biceps: "Bíceps", subescapular: "Subescapular",
  suprailiaca: "Suprailíaca", supra_iliaca: "Suprailíaca",
  abdominal: "Abdominal", axilar_media: "Axilar média",
  peitoral: "Peitoral", coxa_media: "Coxa média",
  sentar_e_alcancar: "Sentar e alcançar", flexoes: "Flexões de braço",
  abdominal_1_min: "Abdominal em 1 min", um_rm: "1RM", rm: "1RM"
};
function aLabel(key) {
  const k = aNormKey(key);
  if (ASSESS_LABELS[k]) return ASSESS_LABELS[k];
  const text = String(key || "").replace(/_/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Registro";
}
function aFmtDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("pt-BR");
}
function aDateValue(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (m) return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const t = Date.parse(iso || "");
  return Number.isNaN(t) ? 0 : t;
}
function aFmt(value, decimals = 1) {
  const n = aNum(value);
  if (n === null) return "—";
  return n.toFixed(decimals).replace(".", ",");
}
function aFmtUnit(value, unit, decimals = 1) {
  const n = aNum(value);
  return n === null ? "—" : `${aFmt(n, decimals)}${unit ? ` ${unit}` : ""}`;
}
function aFmtDelta(delta, unit, decimals = 1) {
  const n = aNum(delta);
  if (n === null) return "—";
  const sign = n > 0 ? "+" : n < 0 ? "-" : "";
  return `${sign}${aFmt(Math.abs(n), decimals)}${unit ? ` ${unit}` : ""}`;
}

/* Mapa nome->número a partir de objeto {cintura: 85} ou lista
   [{name/label/metric, value/cm/valor}]. Chaves viram canônicas pt. */
const ASSESS_KEY_ALIASES = {
  waist: "cintura", waist_cm: "cintura", cintura_cm: "cintura",
  abdomen_cm: "abdomen", abdominal_cm: "abdomen",
  hip: "quadril", hips: "quadril", quadril_cm: "quadril",
  chest: "peito", neck: "pescoco", arm: "braco", thigh: "coxa", calf: "panturrilha"
};
function aNumericMap(raw) {
  const out = {};
  const put = (key, value) => {
    const n = aNum(value);
    if (n === null || !key) return;
    const canonical = ASSESS_KEY_ALIASES[aNormKey(key)] || aNormKey(key);
    if (canonical && out[canonical] === undefined) {
      out[canonical] = { label: aLabel(canonical), value: n };
    }
  };
  const data = aParseJson(raw);
  if (Array.isArray(data)) {
    data.forEach((item) => {
      if (item && typeof item === "object") {
        put(aPick(item, ["name", "label", "metric", "nome", "medida", "key"]),
          aPick(item, ["value", "valor", "cm", "mm", "medida_cm", "result", "resultado"]));
      }
    });
  } else if (data && typeof data === "object") {
    Object.entries(data).forEach(([k, v]) => {
      put(k, v && typeof v === "object"
        ? aPick(v, ["value", "valor", "cm", "mm", "result", "resultado"]) : v);
    });
  }
  return out;
}

/* Entradas genéricas {label, value} para grupos de testes/registros:
   aceita mapa, lista de objetos (nome + campos) e escalares. */
function aEntries(raw) {
  const data = aParseJson(raw);
  const out = [];
  const scalarText = (key, v) => {
    const n = aNum(v);
    if (n !== null && (typeof v === "number" || /^-?\d+(?:[.,]\d+)?\s*(kg|cm|mm|%|reps?|s|min)?$/i.test(String(v).trim()))) {
      const k = aNormKey(key);
      if (/(^|_)(kg|carga|load|rm|um_rm)$/.test(k) || k.includes("carga")) return aFmtUnit(n, "kg");
      if (k.endsWith("_cm")) return aFmtUnit(n, "cm");
      if (k.endsWith("_mm")) return aFmtUnit(n, "mm");
      if (k.includes("pct") || k.includes("percentual")) return aFmtUnit(n, "%");
      const unit = /(kg|cm|mm|%|reps?|s|min)\s*$/i.exec(String(v).trim());
      if (unit) return aFmtUnit(n, unit[1].toLowerCase(), Number.isInteger(n) ? 0 : 1);
      return aFmt(n, Number.isInteger(n) ? 0 : 1);
    }
    return String(v);
  };
  const pushObject = (label, obj) => {
    const parts = Object.entries(obj)
      .filter(([k, v]) => v !== null && v !== undefined && v !== "" &&
        !["name", "label", "nome", "exercise", "exercicio", "test", "teste", "id"].includes(aNormKey(k)))
      .map(([k, v]) => {
        if (v && typeof v === "object") return null;
        const kNorm = aNormKey(k);
        return ["value", "valor", "result", "resultado"].includes(kNorm)
          ? scalarText(label, v) : `${aLabel(k)}: ${scalarText(k, v)}`;
      })
      .filter(Boolean);
    if (parts.length) out.push({ label: aLabel(label), value: parts.join(" · ") });
  };
  if (Array.isArray(data)) {
    data.forEach((item) => {
      if (item && typeof item === "object") {
        pushObject(aPick(item, ["name", "label", "nome", "exercise", "exercicio", "test", "teste", "metric"]) || "Registro", item);
      } else if (item !== null && item !== undefined && item !== "") {
        out.push({ label: "Registro", value: String(item) });
      }
    });
  } else if (data && typeof data === "object") {
    Object.entries(data).forEach(([k, v]) => {
      if (v === null || v === undefined || v === "") return;
      if (Array.isArray(v)) {
        const joined = v.filter((x) => x === null || typeof x !== "object").join(", ");
        if (joined) out.push({ label: aLabel(k), value: joined });
        v.filter((x) => x && typeof x === "object").forEach((item) =>
          pushObject(aPick(item, ["name", "label", "nome", "exercise", "exercicio"]) || k, item));
      } else if (typeof v === "object") {
        pushObject(k, v);
      } else {
        out.push({ label: aLabel(k), value: scalarText(k, v) });
      }
    });
  } else if (data !== null && data !== undefined && data !== "") {
    out.push({ label: "Registro", value: String(data) });
  }
  return out;
}

// Textos de referência padrão por key (os mesmos que o GEST_TE grava
// em cada classificação). O sync compacto omite o reference repetido
// e guarda só key/label/value; aqui a referência é completada pelo
// key. Se o dado trouxer reference próprio, ele prevalece.
const ASSESS_REFERENCE_BY_KEY = {
  imc: "OMS/WHO (1995/2000), classificação do IMC em adultos. Indicativo, não diagnóstico",
  bodyFat: "Classificação Pollock & Wilmore (1993) por sexo/idade; estimativa das 7 dobras por Jackson & Pollock (1978, homens) / Jackson, Pollock & Ward (1980, mulheres) + Siri (1961). Indicativo, não diagnóstico",
  rcq: "Bray & Gray (1988), risco por sexo e faixa etária. Indicativo, não diagnóstico",
  cintura: "OMS/WHO, circunferência da cintura por sexo. Indicativo, não diagnóstico",
  waist: "OMS/WHO, circunferência da cintura por sexo. Indicativo, não diagnóstico",
  cinturaAltura: "Relação cintura/altura (Ashwell & Hsieh, 2005): manter a cintura abaixo da metade da altura. Indicativo, não diagnóstico",
  waistHeight: "Relação cintura/altura (Ashwell & Hsieh, 2005): manter a cintura abaixo da metade da altura. Indicativo, não diagnóstico",
  "cintura-altura": "Relação cintura/altura (Ashwell & Hsieh, 2005): manter a cintura abaixo da metade da altura. Indicativo, não diagnóstico",
  flexiteste: "Flexiteste (Araújo, 1986), escore total e classificação por sexo/idade. Indicativo, não diagnóstico",
  sentarAlcancar: "Sentar e alcançar (Wells & Dillon, 1952), tabela por sexo e faixa etária. Indicativo, não diagnóstico",
  "sentar-alcancar": "Sentar e alcançar (Wells & Dillon, 1952), tabela por sexo e faixa etária. Indicativo, não diagnóstico",
  "rml-situps": "Pollock & Wilmore (1993), tabela por sexo e faixa etária (a mesma da FICHA ALUNO); flexão de braço das mulheres no protocolo modificado (joelhos apoiados)",
  "rml-pushups": "Pollock & Wilmore (1993), tabela por sexo e faixa etária (a mesma da FICHA ALUNO); flexão de braço das mulheres no protocolo modificado (joelhos apoiados)"
};
const ASSESS_REFERENCE_BY_PREFIX = [
  ["flexiteste", "Flexiteste (Araújo, 1986), escore total e classificação por sexo/idade. Indicativo, não diagnóstico"],
  ["sentar", "Sentar e alcançar (Wells & Dillon, 1952), tabela por sexo e faixa etária. Indicativo, não diagnóstico"],
  ["forca-", "1RM pela fórmula de Epley (1985); força relativa = 1RM ÷ peso corporal, sem tabela normativa única para aparelhos — comparar com o histórico do aluno"],
  ["rml-", "Pollock & Wilmore (1993), tabela por sexo e faixa etária (a mesma da FICHA ALUNO); flexão de braço das mulheres no protocolo modificado (joelhos apoiados)"]
];
function aReferenceFor(key, reference) {
  if (reference) return String(reference);
  const k = String(key || "");
  if (ASSESS_REFERENCE_BY_KEY[k]) return ASSESS_REFERENCE_BY_KEY[k];
  const byPrefix = ASSESS_REFERENCE_BY_PREFIX.find(([prefix]) => k.startsWith(prefix));
  return byPrefix ? byPrefix[1] : "";
}

function aClassifications(raw) {
  const data = aParseJson(raw);
  const out = [];
  const push = (label, value, reference, key, extra = {}) => {
    if (value === undefined || value === null || value === "") return;
    out.push({
      key: String(key || aNormKey(label) || ""),
      label: aLabel(label),
      value: typeof value === "object" ? aEntries(value).map((e) => e.value).join(" · ") : String(value),
      reference: aReferenceFor(key, reference),
      /* Escala opcional da régua baixo-normal-alto, quando o GEST_TE
         mandar: nível pronto, posição 0-1 ou limites numéricos. */
      level: String(aPick(extra, ["level", "nivel", "tone", "faixa_nivel", "zone", "zona"]) || ""),
      position: aNum(aPick(extra, ["position", "posicao", "scale_position", "percentile_position"])),
      scaleMin: aNum(aPick(extra, ["scale_min", "min", "minimo", "scaleMin"])),
      scaleMax: aNum(aPick(extra, ["scale_max", "max", "maximo", "scaleMax"])),
      idealMin: aNum(aPick(extra, ["ideal_min", "normal_min", "idealMin", "faixa_min"])),
      idealMax: aNum(aPick(extra, ["ideal_max", "normal_max", "idealMax", "faixa_max"]))
    });
  };
  if (Array.isArray(data)) {
    data.forEach((item) => {
      if (item && typeof item === "object") {
        push(aPick(item, ["label", "name", "metric", "nome", "indicador"]) || "Classificação",
          aPick(item, ["classification", "classificacao", "value", "valor", "result", "resultado", "label_text"]),
          aPick(item, ["reference", "referencia", "faixa", "range", "ref", "fonte"]),
          aPick(item, ["key", "chave", "id"]), item);
      }
    });
  } else if (data && typeof data === "object") {
    Object.entries(data).forEach(([k, v]) => {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        push(aPick(v, ["label", "name", "nome"]) || k,
          aPick(v, ["classification", "classificacao", "value", "valor", "result", "resultado", "label_text"]),
          aPick(v, ["reference", "referencia", "faixa", "range", "ref", "fonte"]),
          aPick(v, ["key", "chave", "id"]) || k, v);
      } else {
        push(k, v, "", k);
      }
    });
  }
  return out;
}

/* Postural: só 4 vistas (frente/costas/direita/esquerda). O resumo
   sucinto do aluno pode vir com vários nomes no data/RPC; todo o
   resto postural (desvios, corretivos, métricas, conclusão técnica,
   notes) é dado técnico do Tiago e NUNCA vai para a área do aluno,
   mesmo se a RPC trouxer — o filtro é aqui, no frontend. */
const POSTURE_VIEWS = [
  { key: "frente", label: "Frente",
    aliases: ["frente", "anterior", "front", "vista_frontal", "frontal"] },
  { key: "costas", label: "Costas",
    aliases: ["costas", "posterior", "back", "vista_posterior", "dorsal"] },
  { key: "direita", label: "Direita",
    aliases: ["direita", "lateral_direita", "lado_direito", "right", "perfil_direito"] },
  { key: "esquerda", label: "Esquerda",
    aliases: ["esquerda", "lateral_esquerda", "lado_esquerdo", "left", "perfil_esquerdo"] }
];
function aPostureView(raw) {
  const k = aNormKey(raw);
  if (!k) return null;
  for (const view of POSTURE_VIEWS) {
    if (view.aliases.some((a) => k === a || k.includes(a))) return view;
  }
  return null;
}
const STUDENT_SUMMARY_KEYS = [
  "studentSummary", "resumoAluno", "postureStudentSummary",
  "student_summary", "resumo_aluno", "postural_student_summary",
  "resumo_postural_aluno", "resumoPosturalAluno", "resumo_para_aluno",
  "summaryForStudent", "resumo_para_o_aluno", "student_posture_summary"
];
function aSummaryText(v) {
  const parsed = aParseJson(v);
  const data = parsed === null && typeof v === "string" ? v : parsed;
  if (Array.isArray(data)) {
    return data.map((x) => aSummaryText(x)).filter(Boolean).join("\n");
  }
  if (data && typeof data === "object") {
    return String(aPick(data, ["text", "texto", "summary", "resumo", "value", "valor"]) || "").trim();
  }
  return String(data ?? "").trim();
}
function aStudentSummary(src, detailObj) {
  const containers = [src, detailObj];
  for (const base of [src, detailObj]) {
    if (!base || typeof base !== "object") continue;
    for (const key of ["postural", "postura", "posture", "postural_assessment",
      "avaliacao_postural", "posturalAssessment"]) {
      const nested = aParseJson(base[key]);
      if (nested && typeof nested === "object" && !Array.isArray(nested)) containers.push(nested);
    }
  }
  for (const container of containers) {
    const found = aSummaryText(aPick(container, STUDENT_SUMMARY_KEYS));
    if (found) return found;
  }
  return "";
}
/* Chaves técnicas que o aluno não vê em nenhuma hipótese. */
const ASSESS_TECHNICAL_RE =
  /(postur|desvio|corretiv|corrective|metric|metrica|angulo|angle|assimetr|escoliose|cifose|lordose|protus|rotacao|inclinacao|desnivel|compensac|achado|finding|formula|densidade|density|soma.*dobra|skinfold_sum|notes|observac|conclusao_tecnica|technical|ia_|ai_|rascunho|draft)/;
function aIsTechnicalKey(key) {
  return ASSESS_TECHNICAL_RE.test(aNormKey(key));
}
/* Dados técnicos posturais para o painel (rótulo "só para você"):
   desvios, corretivos, métricas, conclusão técnica e notes, venham
   de onde vierem no data. O resumo do aluno fica fora daqui. */
function aPosturalTechnical(src, detailObj, groups) {
  const out = [];
  const seen = new Set();
  const push = (label, value) => {
    const text = aSummaryText(value);
    if (!text) return;
    const sig = `${aNormKey(label)}:${text}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    out.push({ label: aLabel(label), value: text });
  };
  const pushEntries = (label, raw) => {
    aEntries(raw).forEach((e) => push(
      e.label === "Registro" ? label : `${aLabel(label)} — ${e.label}`, e.value));
  };
  (groups || []).filter((g) => g.key === "postural")
    .forEach((g) => g.entries.forEach((e) => {
      if (STUDENT_SUMMARY_KEYS.some((k) => aNormKey(k) === aNormKey(e.label))) return;
      push(e.label, e.value);
    }));
  const technicalKeys = [
    "desvios", "deviations", "achados_posturais", "postural_findings",
    "corretivos", "exercicios_corretivos", "correctives", "corrective_exercises",
    "metricas", "metrics", "medidas_posturais", "angulos",
    "conclusao_tecnica", "technical_conclusion", "conclusao_postural",
    "analise_ia", "ai_analysis", "rascunho_ia"
  ];
  for (const base of [src, detailObj]) {
    if (!base || typeof base !== "object") continue;
    for (const key of technicalKeys) {
      if (base[key] !== undefined) pushEntries(key, base[key]);
    }
    for (const key of ["postural", "postura", "posture", "postural_assessment",
      "avaliacao_postural", "posturalAssessment"]) {
      const nested = aParseJson(base[key]);
      if (!nested || typeof nested !== "object" || Array.isArray(nested)) continue;
      Object.entries(nested).forEach(([k, v]) => {
        if (STUDENT_SUMMARY_KEYS.includes(k) || aNormKey(k) === "resumo") return;
        if (["photos", "fotos", "views", "vistas"].includes(aNormKey(k))) return;
        if (v && typeof v === "object") pushEntries(k, v);
        else push(k, v);
      });
    }
  }
  return out;
}

function aPhotos(raw) {
  const data = aParseJson(raw);
  /* Mapa por vista {frente: url, costas: {...}} também entra. */
  let list = Array.isArray(data) ? data : data ? [data] : [];
  if (data && typeof data === "object" && !Array.isArray(data) &&
      !aPick(data, ["url", "src", "signed_url", "public_url", "path", "arquivo"])) {
    list = Object.entries(data).map(([view, v]) =>
      (v && typeof v === "object") ? { ...v, view } : { url: v, view });
  }
  return list.map((item) => {
    if (typeof item === "string") {
      const view = aPostureView(item.split("/").pop());
      return { url: item, view: view?.key || "",
        label: view ? view.label : "Foto compartilhada" };
    }
    if (!item || typeof item !== "object") return null;
    const shared = aPick(item, ["shared", "compartilhada", "shared_with_student", "visible_to_student"]);
    if (shared === false || shared === "false" || shared === 0) return null;
    const url = aPick(item, ["url", "src", "signed_url", "public_url", "path", "arquivo"]);
    if (!url) return null;
    const rawLabel = String(aPick(item, ["label", "nome", "caption", "kind", "tipo"]) || "");
    const view = aPostureView(aPick(item, ["view", "vista", "posicao", "position", "kind", "tipo"])) ||
      aPostureView(rawLabel) || aPostureView(String(url).split("/").pop());
    return {
      url: String(url),
      view: view?.key || "",
      /* Vista conhecida rotula a foto (Frente/Costas/Direita/Esquerda);
         legenda livre só entra quando não é uma das 4 vistas. */
      label: view ? view.label : (rawLabel || "Foto compartilhada")
    };
  }).filter((p) => p && /^(https?:\/\/|data:image\/|assets\/|\/|\.\/)/i.test(p.url))
    .sort((a, b) => {
      const order = POSTURE_VIEWS.map((v) => v.key);
      const ia = order.indexOf(a.view), ib = order.indexOf(b.view);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
}

const ASSESS_TYPE_LABELS = {
  corporal: "Avaliação corporal", composicao_corporal: "Avaliação corporal",
  antropometrica: "Avaliação corporal", antropometria: "Avaliação corporal",
  body: "Avaliação corporal", body_composition: "Avaliação corporal",
  forca: "Avaliação de força", strength: "Avaliação de força",
  um_rm: "Avaliação de força (1RM)", rm: "Avaliação de força (1RM)",
  rml: "Resistência muscular localizada",
  resistencia: "Resistência muscular localizada",
  flexibilidade: "Avaliação de flexibilidade", flexibility: "Avaliação de flexibilidade",
  postural: "Avaliação postural", postura: "Avaliação postural",
  nutricional: "Avaliação nutricional", nutrition: "Avaliação nutricional"
};
const ASSESS_GROUP_DEFS = [
  { key: "strength", title: "Força / 1RM",
    aliases: ["strength", "forca", "one_rm", "um_rm", "rm", "testes_forca", "cargas"] },
  { key: "rml", title: "Resistência muscular localizada (RML)",
    aliases: ["rml", "resistencia_muscular", "resistencia", "endurance"] },
  { key: "flexibility", title: "Flexibilidade",
    aliases: ["flexibility", "flexibilidade", "mobilidade"] },
  { key: "postural", title: "Postural",
    aliases: ["postural", "postura", "desvios", "postural_findings", "achados_posturais"] }
];
const ASSESS_CONSUMED_KEYS = new Set([
  "id", "student_id", "aluno_id", "type", "tipo", "kind", "category", "categoria",
  "assessed_on", "assessed_at", "date", "data", "data_avaliacao", "created_at",
  "weight_kg", "peso_kg", "peso", "weight", "height_m", "height_cm", "altura_m",
  "altura_cm", "altura", "height", "body_fat_pct", "percentual_gordura",
  "gordura_pct", "fat_pct", "bf_pct", "lean_mass_kg", "massa_magra_kg",
  "massa_magra", "lean_mass", "fat_mass_kg", "massa_gorda_kg", "massa_gorda",
  "fat_mass", "bmi", "imc", "waist_hip_ratio", "rcq", "waist_hip",
  "conclusion", "conclusao", "notes", "observacoes", "obs", "comentarios",
  "perimeters", "perimetros", "circunferencias", "circumferences",
  "skinfolds", "dobras", "dobras_cutaneas", "classifications", "classificacoes",
  "photos", "fotos", "postural_photos", "shared_photos", "fotos_compartilhadas",
  "tests", "testes", "status", "approved", "aprovado",
  "waist_height_ratio", "cintura_altura", "relacao_cintura_altura", "rca",
  "sexo", "sex", "idade", "age", "student_summary", "resumo_aluno",
  "studentsummary", "resumoaluno", "posturestudentsummary"
]);

function normalizeAssessment(raw, index = 0) {
  const src = (raw && typeof raw === "object") ? raw : {};
  const detail = aParseJson(aPick(src, ["data", "detalhes", "details", "payload", "dados"])) || {};
  const detailObj = (detail && typeof detail === "object" && !Array.isArray(detail)) ? detail : {};
  /* Contêineres aninhados do GEST_TE (antropometria/índices/medidas)
     entram na leitura defensiva sem mudar o formato esperado. */
  const nestedContainers = ["antropometria", "anthropometry", "medidas",
    "indices", "indicadores", "composicao", "composicao_corporal"]
    .map((k) => aParseJson(detailObj[k]))
    .filter((v) => v && typeof v === "object" && !Array.isArray(v));
  const from = (keys) => {
    const v = aPick(src, keys);
    if (v !== undefined) return v;
    const d = aPick(detailObj, keys);
    if (d !== undefined) return d;
    for (const container of nestedContainers) {
      const n = aPick(container, keys);
      if (n !== undefined) return n;
    }
    return undefined;
  };
  const typeRaw = String(from(["type", "tipo", "kind", "category", "categoria"]) || "");
  const typeKey = aNormKey(typeRaw);
  const date = String(from(["assessed_on", "assessed_at", "date", "data_avaliacao", "created_at"]) || "");
  let heightM = aNum(from(["height_m", "altura_m"]));
  const heightRaw = aNum(from(["height_cm", "altura_cm", "altura", "height"]));
  if (heightM === null && heightRaw !== null) heightM = heightRaw > 3 ? heightRaw / 100 : heightRaw;
  let bodyFatPct = aNum(from(["body_fat_pct", "percentual_gordura", "gordura_pct", "fat_pct", "bf_pct", "percentual_de_gordura"]));
  if (bodyFatPct !== null && bodyFatPct > 0 && bodyFatPct <= 1) bodyFatPct *= 100;
  const tests = aParseJson(from(["tests", "testes"])) || {};
  const testsObj = (tests && typeof tests === "object" && !Array.isArray(tests)) ? tests : {};
  const groups = ASSESS_GROUP_DEFS.map((def) => {
    let entries = [];
    for (const alias of def.aliases) {
      const value = from([alias]) ?? aPick(testsObj, [alias]);
      if (value !== undefined) entries = entries.concat(aEntries(value));
    }
    return { key: def.key, title: def.title, entries };
  }).filter((g) => g.entries.length);
  const consumed = new Set(ASSESS_CONSUMED_KEYS);
  ASSESS_GROUP_DEFS.forEach((def) => def.aliases.forEach((a) => consumed.add(a)));
  STUDENT_SUMMARY_KEYS.forEach((k) => consumed.add(aNormKey(k)));
  /* extra = só o que o aluno pode ver; chave técnica (postural,
     desvios, corretivos, métricas, fórmula, notes...) fica em
     technicalExtra, visível só no painel do Tiago. */
  const extra = [];
  const technicalExtra = [];
  Object.entries(detailObj).forEach(([k, v]) => {
    if (consumed.has(aNormKey(k)) || v === null || v === undefined || v === "") return;
    const entries = aEntries(v).filter((e) =>
      !STUDENT_SUMMARY_KEYS.some((key) => aNormKey(key) === aNormKey(e.label)));
    if (!entries.length) return;
    (aIsTechnicalKey(k) ? technicalExtra : extra)
      .push({ title: aLabel(k), entries });
  });
  const perimeters = aNumericMap(from(["perimeters", "perimetros", "circunferencias", "circumferences"]));
  let waistHeightRatio = aNum(from(["waist_height_ratio", "cintura_altura",
    "relacao_cintura_altura", "rca", "waistHeightRatio", "cinturaAltura"]));
  if (waistHeightRatio === null && perimeters.cintura && heightM) {
    waistHeightRatio = perimeters.cintura.value / (heightM * 100);
  }
  const studentSummary = aStudentSummary(src, detailObj);
  const posturalTechnical = aPosturalTechnical(src, detailObj, groups);
  const posturalPhotos = [];
  for (const base of [src, detailObj]) {
    for (const key of ["postural", "postura", "posture", "postural_assessment",
      "avaliacao_postural", "posturalAssessment"]) {
      const nested = aParseJson(base?.[key]);
      if (nested && typeof nested === "object" && !Array.isArray(nested)) {
        posturalPhotos.push(...aPhotos(aPick(nested, ["photos", "fotos", "views", "vistas"])));
      }
    }
  }
  const photosByUrl = new Map();
  [...aPhotos(from(["photos", "fotos", "shared_photos", "fotos_compartilhadas"])),
   ...aPhotos(from(["postural_photos", "fotos_posturais"])), ...posturalPhotos]
    .forEach((photo) => { const k = `${photo.url}|${photo.view}`; if (!photosByUrl.has(k)) photosByUrl.set(k, photo); });
  const assessment = {
    id: String(aPick(src, ["id", "assessment_id", "avaliacao_id"]) ?? `avaliacao-${index + 1}`),
    type: typeRaw,
    typeKey,
    label: ASSESS_TYPE_LABELS[typeKey] || (typeRaw ? aLabel(typeRaw) : "Avaliação"),
    date,
    dateLabel: aFmtDate(date),
    dateValue: aDateValue(date),
    weightKg: aNum(from(["weight_kg", "peso_kg", "peso", "weight"])),
    heightM,
    bodyFatPct,
    leanMassKg: aNum(from(["lean_mass_kg", "massa_magra_kg", "massa_magra", "lean_mass"])),
    fatMassKg: aNum(from(["fat_mass_kg", "massa_gorda_kg", "massa_gorda", "fat_mass"])),
    bmi: aNum(from(["bmi", "imc"])),
    waistHipRatio: aNum(from(["waist_hip_ratio", "rcq", "waist_hip", "relacao_cintura_quadril"])),
    waistHeightRatio,
    perimeters,
    skinfolds: aNumericMap(from(["skinfolds", "dobras", "dobras_cutaneas"])),
    classifications: aClassifications(from(["classifications", "classificacoes"])),
    /* Grupo postural NÃO fica em groups (visão do aluno): ele vira
       posturalTechnical, só do painel. */
    groups: groups.filter((g) => g.key !== "postural"),
    extra,
    technicalExtra,
    studentSummary,
    posturalTechnical,
    conclusion: String(from(["conclusion", "conclusao"]) || ""),
    notes: String(from(["notes", "observacoes", "obs", "comentarios"]) || ""),
    photos: [...photosByUrl.values()].sort((a, b) => {
      const order = POSTURE_VIEWS.map((v) => v.key);
      const ia = order.indexOf(a.view), ib = order.indexOf(b.view);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    })
  };
  assessment.isPostural = ["postural", "postura"].includes(typeKey) ||
    Boolean(studentSummary) || posturalTechnical.length > 0;
  assessment.isBody = ["corporal", "composicao_corporal", "antropometrica",
    "antropometria", "body", "body_composition"].includes(typeKey) ||
    assessment.weightKg !== null || assessment.bodyFatPct !== null;
  return assessment;
}

function aReportApproved(raw) {
  if (!raw || typeof raw !== "object") return false;
  const approved = aPick(raw, ["approved", "aprovado", "published", "publicado", "released", "liberado"]);
  if (approved === false || approved === "false" || approved === 0) return false;
  const status = aNormKey(aPick(raw, ["status", "situacao", "state"]) || "");
  if (status) {
    return ["approved", "aprovado", "published", "publicado", "released",
      "liberado", "sent", "enviado", "final", "finalizado"].includes(status);
  }
  return true;
}

function normalizeAssessmentsPayload(payload) {
  const root = aParseJson(payload);
  let rawAssessments = [];
  let rawReports = [];
  if (Array.isArray(root)) {
    rawAssessments = root;
  } else if (root && typeof root === "object") {
    rawAssessments = aPick(root, ["assessments", "avaliacoes", "student_assessments"]) || [];
    rawReports = aPick(root, ["reports", "relatorios", "assessment_reports",
      "student_reports", "relatorios_aprovados"]) || [];
    if (!Array.isArray(rawAssessments)) rawAssessments = [];
    if (!Array.isArray(rawReports)) rawReports = [];
  }
  const assessments = rawAssessments
    .map((raw, i) => normalizeAssessment(raw, i))
    .sort((a, b) => b.dateValue - a.dateValue);
  const byId = new Map(assessments.map((a) => [String(a.id), a]));
  const reports = rawReports.filter(aReportApproved).map((raw, i) => {
    const embedded = aPick(raw, ["assessments", "avaliacoes", "selected_assessments",
      "avaliacoes_selecionadas", "comparison", "comparacao"]);
    let selected = [];
    if (Array.isArray(embedded) && embedded.length && typeof embedded[0] === "object") {
      selected = embedded.map((item, j) => {
        const ref = byId.get(String(aPick(item, ["id", "assessment_id", "avaliacao_id"]) ?? ""));
        return ref || normalizeAssessment(item, j);
      });
    } else {
      const ids = aPick(raw, ["assessment_ids", "selected_assessment_ids",
        "avaliacao_ids", "ids_avaliacoes"]) ||
        (Array.isArray(embedded) ? embedded : []);
      selected = (Array.isArray(ids) ? ids : [])
        .map((id) => byId.get(String(id && typeof id === "object"
          ? aPick(id, ["id", "assessment_id", "avaliacao_id"]) : id)))
        .filter(Boolean);
    }
    selected = [...selected].sort((a, b) => a.dateValue - b.dateValue);
    const starts = aPick(raw, ["starts_on", "period_start", "inicio", "data_inicio"]);
    const ends = aPick(raw, ["ends_on", "period_end", "fim", "data_fim"]);
    const period = String(aPick(raw, ["period_label", "periodo", "period"]) ||
      (starts && ends ? `${aFmtDate(starts)} a ${aFmtDate(ends)}` : ""));
    const rawSteps = aPick(raw, ["next_steps", "proximos_passos", "nextSteps", "recomendacoes"]);
    const nextSteps = (Array.isArray(rawSteps) ? rawSteps : String(rawSteps || "").split(/\n+/))
      .map((s) => String(s && typeof s === "object"
        ? aPick(s, ["text", "texto", "title", "titulo"]) || "" : s).trim())
      .filter(Boolean);
    return {
      id: String(aPick(raw, ["id", "report_id", "relatorio_id"]) ?? `relatorio-${i + 1}`),
      title: String(aPick(raw, ["title", "titulo", "name", "nome"]) || "Relatório do Tiago"),
      period,
      summary: String(aPick(raw, ["summary", "resumo", "intro", "introducao", "conclusion", "conclusao"]) || ""),
      nextSteps,
      assessments: selected
    };
  });
  return { assessments, reports };
}

const ASSESS_METRICS = [
  { key: "weight", label: "Peso", unit: "kg", decimals: 1, get: (a) => a.weightKg },
  { key: "body_fat", label: "% de gordura", unit: "%", decimals: 1, get: (a) => a.bodyFatPct },
  { key: "lean_mass", label: "Massa magra", unit: "kg", decimals: 1, get: (a) => a.leanMassKg },
  { key: "fat_mass", label: "Massa gorda", unit: "kg", decimals: 1, get: (a) => a.fatMassKg },
  { key: "waist", label: "Cintura", unit: "cm", decimals: 1, get: (a) => a.perimeters.cintura?.value ?? null },
  { key: "abdomen", label: "Abdômen", unit: "cm", decimals: 1, get: (a) => a.perimeters.abdomen?.value ?? null },
  { key: "hip", label: "Quadril", unit: "cm", decimals: 1, get: (a) => a.perimeters.quadril?.value ?? null }
];
function assessMetric(key) {
  return ASSESS_METRICS.find((m) => m.key === key) || ASSESS_METRICS[0];
}
function assessmentMetricSeries(assessments, metricKey) {
  const metric = assessMetric(metricKey);
  return (Array.isArray(assessments) ? assessments : [])
    .map((a) => ({ date: a.date, dateLabel: a.dateLabel, dateValue: a.dateValue, value: metric.get(a) }))
    .filter((p) => p.value !== null && p.value !== undefined && Number.isFinite(p.value))
    .sort((a, b) => a.dateValue - b.dateValue);
}
/* Cartões de evolução: último valor + variação desde a primeira
   avaliação corporal que tem aquela métrica. */
function assessmentEvolution(assessments) {
  return ASSESS_METRICS.slice(0, 4).map((metric) => {
    const series = assessmentMetricSeries(
      (assessments || []).filter((a) => a.isBody), metric.key);
    if (!series.length) return null;
    const first = series[0];
    const latest = series[series.length - 1];
    return {
      key: metric.key, label: metric.label, unit: metric.unit,
      decimals: metric.decimals, count: series.length,
      first: first.value, firstDateLabel: first.dateLabel,
      latest: latest.value, latestDateLabel: latest.dateLabel,
      delta: series.length > 1 ? latest.value - first.value : null
    };
  }).filter(Boolean);
}

function renderAssessChart(assessments, metricKey) {
  const metric = assessMetric(metricKey);
  const series = assessmentMetricSeries(assessments, metric.key);
  if (!series.length) {
    return `<p class="assess-chart-empty">Ainda não há registro de ${aEsc(metric.label.toLowerCase())} nas tuas avaliações.</p>`;
  }
  const W = 340, H = 172, padL = 10, padR = 10, padT = 24, padB = 26;
  const values = series.map((p) => p.value);
  let min = Math.min(...values), max = Math.max(...values);
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  min -= span * 0.12; max += span * 0.12;
  const x = (i) => series.length === 1 ? W / 2
    : padL + (W - padL - padR) * (i / (series.length - 1));
  const y = (v) => padT + (H - padT - padB) * (1 - (v - min) / (max - min));
  const points = series.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const first = series[0], latest = series[series.length - 1];
  const labelFor = (p, i, anchor) =>
    `<text class="assess-chart-value" x="${x(i).toFixed(1)}" y="${(y(p.value) - 9).toFixed(1)}" text-anchor="${anchor}">${aEsc(aFmtUnit(p.value, metric.unit, metric.decimals))}</text>`;
  return `<svg class="assess-chart" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Gráfico de ${aEsc(metric.label)}: de ${aEsc(aFmtUnit(first.value, metric.unit, metric.decimals))} em ${aEsc(first.dateLabel)} para ${aEsc(aFmtUnit(latest.value, metric.unit, metric.decimals))} em ${aEsc(latest.dateLabel)}">
    <desc>Evolução de ${aEsc(metric.label)} em ${series.length} avaliações.</desc>
    <line class="assess-chart-axis" x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}"></line>
    ${series.length > 1 ? `<polyline class="assess-chart-line" points="${points}"></polyline>` : ""}
    ${series.map((p, i) => `<circle class="assess-chart-dot" cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="4"><title>${aEsc(p.dateLabel)}: ${aEsc(aFmtUnit(p.value, metric.unit, metric.decimals))}</title></circle>`).join("")}
    ${labelFor(first, 0, series.length === 1 ? "middle" : "start")}
    ${series.length > 1 ? labelFor(latest, series.length - 1, "end") : ""}
    <text class="assess-chart-date" x="${padL}" y="${H - 8}" text-anchor="start">${aEsc(first.dateLabel)}</text>
    ${series.length > 1 ? `<text class="assess-chart-date" x="${W - padR}" y="${H - 8}" text-anchor="end">${aEsc(latest.dateLabel)}</text>` : ""}
  </svg>`;
}

function aKvList(entries) {
  return `<dl class="assess-kv">${entries.map((e) =>
    `<div><dt>${aEsc(e.label)}</dt><dd>${aEsc(e.value)}</dd></div>`).join("")}</dl>`;
}
function aNumericEntries(map, unit) {
  const order = ["cintura", "abdomen", "quadril"];
  return Object.entries(map)
    .sort(([a], [b]) => {
      const ia = order.indexOf(a), ib = order.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    })
    .map(([, item]) => ({ label: item.label, value: aFmtUnit(item.value, unit) }));
}

/* Classificação: chip curto (parte depois do travessão), tom e
   posição na régua baixo-normal-alto. Escala numérica do dado manda;
   sem escala, o texto da classificação indica o trecho. */
function aClassificationChipText(c) {
  const value = String(c?.value || "").trim();
  const parts = value.split(/\s+[—–-]\s+/);
  if (parts.length > 1 && aNum(parts[0]) !== null) return parts.slice(1).join(" — ").trim();
  return value;
}
function aClassificationScale(c) {
  const text = aNormKey(`${c?.level || ""} ${c?.value || ""}`).replace(/_/g, " ");
  let segment = "normal";
  if (/\b(baixo|baixa|abaixo|magro|deficit|fraco|insuficiente|low)\b/.test(text)) segment = "low";
  else if (/\b(alto|alta|acima|sobrepeso|obesidade|elevado|excelente|high)\b/.test(text) ||
           /risco alto|muito bom/.test(text)) segment = "high";
  else if (/\b(moderado|atencao|limitrofe|borderline|regular)\b/.test(text)) segment = "attention";
  let tone = "neutral";
  if (/\b(normal|adequado|adequada|bom|boa|ideal|esperado|saudavel|excelente)\b/.test(text) ||
      /muito bom/.test(text)) tone = "good";
  else if (/obesidade|risco alto|\b(ruim|fraco)\b/.test(text)) tone = "bad";
  else if (/\b(moderado|atencao|sobrepeso|abaixo|acima|limitrofe|regular|baixo|alto)\b/.test(text)) tone = "attention";
  let position = null;
  if (c?.position !== null && c?.position !== undefined) {
    position = c.position > 1 ? c.position / 100 : c.position;
  } else {
    const numeric = aNum(c?.value);
    if (numeric !== null && c?.idealMin !== null && c?.idealMin !== undefined &&
        c?.idealMax !== null && c?.idealMax !== undefined &&
        c.idealMax > c.idealMin) {
      /* Faixa ideal ocupa o terço central da régua. */
      const span = c.idealMax - c.idealMin;
      position = numeric < c.idealMin
        ? (1 / 3) * Math.max(0, 1 - (c.idealMin - numeric) / span)
        : numeric > c.idealMax
          ? (2 / 3) + (1 / 3) * Math.min(1, (numeric - c.idealMax) / span)
          : (1 / 3) + (1 / 3) * ((numeric - c.idealMin) / span);
    } else if (numeric !== null && c?.scaleMin !== null && c?.scaleMin !== undefined &&
        c?.scaleMax !== null && c?.scaleMax !== undefined &&
        c.scaleMax > c.scaleMin) {
      position = (numeric - c.scaleMin) / (c.scaleMax - c.scaleMin);
    }
  }
  if (position === null) {
    position = { low: 1 / 6, normal: 1 / 2, attention: 0.62, high: 5 / 6 }[segment];
  }
  position = Math.min(0.97, Math.max(0.03, position));
  return { segment, tone, position };
}
function renderClassificationRuler(c) {
  const scale = aClassificationScale(c);
  const pct = (scale.position * 100).toFixed(1);
  return `<div class="assess-ruler-row">
    <div class="assess-ruler-head"><strong>${aEsc(c.label)}</strong>
      <span class="assess-chip tone-${scale.tone}">${aEsc(aClassificationChipText(c))}</span></div>
    <div class="assess-ruler" role="img"
      aria-label="${aEsc(c.label)}: ${aEsc(c.value)} (régua baixo, normal, alto)">
      <span class="assess-ruler-seg seg-low"></span><span class="assess-ruler-seg seg-normal"></span><span class="assess-ruler-seg seg-high"></span>
      <span class="assess-ruler-marker tone-${scale.tone}" style="left:${pct}%"></span>
    </div>
    <div class="assess-ruler-labels" aria-hidden="true"><span>Baixo</span><span>Normal</span><span>Alto</span></div>
  </div>`;
}
function latestClassifications(assessments) {
  const sorted = [...(assessments || [])].sort((a, b) => b.dateValue - a.dateValue);
  const byKey = new Map();
  sorted.forEach((a) => (a.classifications || []).forEach((c) => {
    const key = aNormKey(c.key || c.label);
    if (key && !byKey.has(key)) byKey.set(key, c);
  }));
  return [...byKey.values()];
}
function renderClassificationRulers(assessments) {
  const classifications = latestClassifications(assessments);
  if (!classifications.length) return "";
  const refs = [...new Set(classifications.map((c) => c.reference).filter(Boolean))];
  return `<section class="card assess-card" aria-label="Classificações atuais">
    <h2>Classificações atuais</h2>
    <p>Onde cada índice está na régua baixo · normal · alto, pela classificação mais recente.</p>
    ${classifications.map(renderClassificationRuler).join("")}
    ${refs.length ? `<div class="assess-footnotes">${refs.map((r, i) =>
      `<p><sup>${i + 1}</sup> Referência: ${aEsc(r)}</p>`).join("")}</div>` : ""}
  </section>`;
}

/* Planilha antropométrica: blocos, medidas nas linhas, datas nas
   colunas, variação com seta/cor, chip de classificação na coluna
   mais recente e referência em rodapé. Aluno: resumida, sem dobras
   nem fórmula. Painel: completa, com dobras. */
const SHEET_CLASSIFICATION_ALIASES = {
  weight: ["peso", "weight"],
  body_fat: ["bodyfat", "body_fat", "percentual_gordura", "percentual_de_gordura", "gordura"],
  lean_mass: ["massa_magra", "lean_mass", "leanmass"],
  fat_mass: ["massa_gorda", "fat_mass", "fatmass"],
  bmi: ["imc", "bmi"],
  rcq: ["rcq", "waist_hip_ratio", "relacao_cintura_quadril"],
  waist_height: ["cinturaaltura", "cintura_altura", "waistheight", "waist_height",
    "relacao_cintura_altura", "rca"],
  cintura: ["cintura", "waist"]
};
function aClassificationForRow(assessment, rowKey) {
  const aliases = SHEET_CLASSIFICATION_ALIASES[rowKey] || [aNormKey(rowKey)];
  return (assessment.classifications || []).find((c) => {
    const key = aNormKey(c.key).replace(/_/g, "");
    const label = aNormKey(c.label);
    return aliases.some((alias) => {
      const a = aNormKey(alias);
      return key === a.replace(/_/g, "") || label === a;
    });
  }) || null;
}
function buildAnthropometrySheet(assessments, audience = "student") {
  const columns = (assessments || [])
    .filter((a) => a.isBody || Object.keys(a.perimeters || {}).length ||
      (audience === "admin" && Object.keys(a.skinfolds || {}).length))
    .sort((a, b) => a.dateValue - b.dateValue);
  if (!columns.length) return { columns: [], blocks: [], references: [] };
  const row = (key, label, unit, decimals, get, betterWhen = null) => {
    const values = columns.map((a) => get(a));
    const present = values.filter((v) => v !== null && v !== undefined && Number.isFinite(v));
    const delta = present.length > 1 ? present[present.length - 1] - present[0] : null;
    const classifications = columns.map((a) => aClassificationForRow(a, key));
    return { key, label, unit, decimals, values, delta, betterWhen, classifications,
      latestClassification: [...classifications].reverse().find(Boolean) || null };
  };
  const blocks = [];
  const addBlock = (key, title, rows) => {
    const kept = rows.filter((r) => r.values.some((v) => v !== null && v !== undefined));
    if (kept.length) blocks.push({ key, title, rows: kept });
  };
  addBlock("composicao", "Composição corporal", [
    row("weight", "Peso", "kg", 1, (a) => a.weightKg),
    row("height", "Altura", "m", 2, (a) => a.heightM),
    row("body_fat", "% de gordura", "%", 1, (a) => a.bodyFatPct, "down"),
    row("lean_mass", "Massa magra", "kg", 1, (a) => a.leanMassKg, "up"),
    row("fat_mass", "Massa gorda", "kg", 1, (a) => a.fatMassKg, "down")
  ]);
  addBlock("indices", "Índices", [
    row("bmi", "IMC", "", 1, (a) => a.bmi),
    row("rcq", "RCQ (cintura/quadril)", "", 2, (a) => a.waistHipRatio, "down"),
    row("waist_height", "Cintura/altura", "", 2, (a) => a.waistHeightRatio, "down")
  ]);
  const perimeterKeys = [];
  columns.forEach((a) => Object.keys(a.perimeters || {}).forEach((k) => {
    if (!perimeterKeys.includes(k)) perimeterKeys.push(k);
  }));
  const perimeterOrder = ["cintura", "abdomen", "quadril"];
  perimeterKeys.sort((a, b) =>
    (perimeterOrder.indexOf(a) < 0 ? 99 : perimeterOrder.indexOf(a)) -
    (perimeterOrder.indexOf(b) < 0 ? 99 : perimeterOrder.indexOf(b)) ||
    a.localeCompare(b));
  addBlock("perimetros", "Perímetros", perimeterKeys.map((k) =>
    row(k, columns.find((a) => a.perimeters[k])?.perimeters[k].label || aLabel(k),
      "cm", 1, (a) => a.perimeters[k]?.value ?? null,
      ["cintura", "abdomen"].includes(k) ? "down" : null)));
  if (audience === "admin") {
    const skinfoldKeys = [];
    columns.forEach((a) => Object.keys(a.skinfolds || {}).forEach((k) => {
      if (!skinfoldKeys.includes(k)) skinfoldKeys.push(k);
    }));
    addBlock("dobras", "Dobras cutâneas (só para você)", skinfoldKeys.map((k) =>
      row(`dobra_${k}`, columns.find((a) => a.skinfolds[k])?.skinfolds[k].label || aLabel(k),
        "mm", 1, (a) => a.skinfolds[k]?.value ?? null, "down")));
  }
  /* Testes físicos (força relativa, RML, flexiteste, sentar e
     alcançar): linhas a partir dos grupos e das classificações. */
  const testRows = new Map();
  const all = [...(assessments || [])].sort((a, b) => a.dateValue - b.dateValue);
  all.forEach((a) => {
    (a.groups || []).forEach((g) => g.entries.forEach((e) => {
      const key = `teste_${aNormKey(e.label)}`;
      if (!testRows.has(key)) {
        testRows.set(key, { key, label: e.label, unit: "", decimals: 1,
          betterWhen: "up", byAssessment: new Map(), classifications: [] });
      }
    }));
    (a.classifications || []).forEach((c) => {
      if (/^(rml|flexiteste|sentar|forca)/.test(aNormKey(c.key))) {
        const key = `teste_${aNormKey(c.key)}`;
        if (!testRows.has(key)) {
          testRows.set(key, { key, label: c.label, unit: "", decimals: 1,
            betterWhen: "up", byAssessment: new Map(), classifications: [] });
        }
      }
    });
  });
  if (testRows.size && all.length) {
    /* Colunas dos testes seguem as datas corporais quando existem;
       senão, as datas de todas as avaliações com teste. */
    const testColumns = columns.length ? columns : all;
    const rows = [...testRows.values()].map((def) => {
      /* O teste pode morar numa avaliação separada na mesma data da
         coluna corporal: casa pela data, não só pela identidade. */
      const sameDate = (column) => all.filter((a) =>
        a === column || (column.dateValue && a.dateValue === column.dateValue));
      const values = testColumns.map((column) => {
        for (const a of sameDate(column)) {
          for (const g of a.groups || []) {
            const entry = g.entries.find((e) => `teste_${aNormKey(e.label)}` === def.key);
            if (entry) return aNum(entry.value);
          }
          const c = (a.classifications || []).find((x) =>
            `teste_${aNormKey(x.key)}` === def.key);
          if (c) return aNum(c.value);
        }
        return null;
      });
      const classifications = testColumns.map((column) => {
        for (const a of sameDate(column)) {
          const c = (a.classifications || []).find((x) =>
            `teste_${aNormKey(x.key)}` === def.key);
          if (c) return c;
        }
        return null;
      });
      const present = values.filter((v) => v !== null && v !== undefined);
      return { ...def, values, classifications,
        delta: present.length > 1 ? present[present.length - 1] - present[0] : null,
        latestClassification: [...classifications].reverse().find(Boolean) || null,
        columns: testColumns };
    }).filter((r) => r.values.some((v) => v !== null && v !== undefined));
    if (rows.length) blocks.push({ key: "testes", title: "Testes físicos", rows });
  }
  const references = [];
  blocks.forEach((block) => block.rows.forEach((r) => {
    const ref = r.latestClassification?.reference;
    if (ref && !references.includes(ref)) references.push(ref);
  }));
  return { columns, blocks, references };
}
function aDeltaPresentation(delta, betterWhen) {
  if (delta === null || delta === undefined) return { arrow: "", tone: "neutral" };
  const arrow = delta > 0 ? "↑" : delta < 0 ? "↓" : "→";
  let tone = "neutral";
  if (betterWhen && delta !== 0) {
    tone = (betterWhen === "down" ? delta < 0 : delta > 0) ? "good" : "attention";
  }
  return { arrow, tone };
}
function renderAnthropometrySheet(assessments, audience = "student", title = "") {
  const sheet = buildAnthropometrySheet(assessments, audience);
  if (!sheet.blocks.length) return "";
  const heading = title || (audience === "admin"
    ? "Antropometria completa" : "Antropometria");
  const colCount = sheet.columns.length;
  const refIndex = (ref) => sheet.references.indexOf(ref) + 1;
  return `<section class="card assess-card assess-sheet-card" aria-label="${aEsc(heading)}">
    <h2>${aEsc(heading)}</h2>
    <p>Medidas nas linhas e datas nas colunas${colCount > 1
      ? "; a variação compara a primeira com a mais recente" : ""}. No celular, arrasta a tabela para o lado: a coluna da medida fica fixa.</p>
    <div class="table-wrap assess-sheet-wrap"><table class="assess-sheet">
      <thead><tr><th class="assess-sheet-measure" scope="col">Medida</th>
        ${sheet.columns.map((a) => `<th scope="col">${aEsc(a.dateLabel || a.label)}</th>`).join("")}
        ${colCount > 1 ? `<th scope="col">Variação</th>` : ""}</tr></thead>
      <tbody>${sheet.blocks.map((block) => `
        <tr class="assess-sheet-block"><th colspan="${colCount + (colCount > 1 ? 2 : 1)}" scope="colgroup">${aEsc(block.title)}</th></tr>
        ${block.rows.map((r) => {
          const delta = aDeltaPresentation(r.delta, r.betterWhen);
          const latestIdx = r.values.length - 1;
          return `<tr><th class="assess-sheet-measure" scope="row">${aEsc(r.label)}${r.unit ? ` <span class="assess-sheet-unit">(${aEsc(r.unit)})</span>` : ""}</th>
            ${r.values.map((v, i) => {
              const c = i === latestIdx ? r.latestClassification : null;
              const chip = c ? `<span class="assess-chip tone-${aClassificationScale(c).tone}">${aEsc(aClassificationChipText(c))}${c.reference ? `<sup>${refIndex(c.reference)}</sup>` : ""}</span>` : "";
              return `<td>${aEsc(aFmt(v, r.decimals))}${chip}</td>`;
            }).join("")}
            ${colCount > 1 ? `<td class="assess-delta tone-${delta.tone}">${r.delta === null ? "—" :
              `<span aria-hidden="true">${delta.arrow}</span> <strong>${aEsc(aFmtDelta(r.delta, r.unit, r.decimals))}</strong>`}</td>` : ""}
          </tr>`;
        }).join("")}`).join("")}
      </tbody>
    </table></div>
    ${sheet.references.length ? `<div class="assess-footnotes">${sheet.references.map((ref, i) =>
      `<p><sup>${i + 1}</sup> Referência: ${aEsc(ref)}</p>`).join("")}</div>` : ""}
  </section>`;
}

/* Composição empilhada: massa magra + massa gorda por data. */
function renderCompositionChart(assessments) {
  const series = (assessments || [])
    .filter((a) => a.leanMassKg !== null && a.fatMassKg !== null)
    .sort((a, b) => a.dateValue - b.dateValue);
  if (!series.length) {
    return `<p class="assess-chart-empty">Ainda não há massa magra e massa gorda registradas juntas.</p>`;
  }
  const W = 340, H = 190, padL = 10, padR = 10, padT = 26, padB = 30;
  const maxTotal = Math.max(...series.map((a) => a.leanMassKg + a.fatMassKg)) * 1.08;
  const slot = (W - padL - padR) / series.length;
  const barW = Math.min(56, slot * 0.58);
  const y = (v) => padT + (H - padT - padB) * (1 - v / maxTotal);
  const bars = series.map((a, i) => {
    const cx = padL + slot * i + slot / 2;
    const leanTop = y(a.leanMassKg), fatTop = y(a.leanMassKg + a.fatMassKg);
    const base = H - padB;
    return `<g>
      <rect class="assess-bar-lean" x="${(cx - barW / 2).toFixed(1)}" y="${leanTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${(base - leanTop).toFixed(1)}"><title>${aEsc(a.dateLabel)}: massa magra ${aEsc(aFmtUnit(a.leanMassKg, "kg"))}</title></rect>
      <rect class="assess-bar-fat" x="${(cx - barW / 2).toFixed(1)}" y="${fatTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${(leanTop - fatTop).toFixed(1)}"><title>${aEsc(a.dateLabel)}: massa gorda ${aEsc(aFmtUnit(a.fatMassKg, "kg"))}</title></rect>
      <text class="assess-chart-value" x="${cx.toFixed(1)}" y="${(fatTop - 7).toFixed(1)}" text-anchor="middle">${aEsc(aFmtUnit(a.leanMassKg + a.fatMassKg, "kg"))}</text>
      <text class="assess-chart-date" x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle">${aEsc(a.dateLabel)}</text>
    </g>`;
  }).join("");
  const first = series[0], latest = series[series.length - 1];
  return `<svg class="assess-chart assess-composition" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Composição corporal empilhada: massa magra de ${aEsc(aFmtUnit(first.leanMassKg, "kg"))} para ${aEsc(aFmtUnit(latest.leanMassKg, "kg"))} e massa gorda de ${aEsc(aFmtUnit(first.fatMassKg, "kg"))} para ${aEsc(aFmtUnit(latest.fatMassKg, "kg"))}">
    <line class="assess-chart-axis" x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}"></line>
    ${bars}
  </svg>
  <p class="assess-chart-legend"><span class="assess-swatch lean"></span>Massa magra
    <span class="assess-swatch fat"></span>Massa gorda</p>`;
}
function renderAssessCharts(assessments) {
  const charts = [
    { key: "weight", title: "Peso", html: renderAssessChart(assessments, "weight") },
    { key: "body_fat", title: "% de gordura", html: renderAssessChart(assessments, "body_fat") },
    { key: "composition", title: "Composição (massa magra × gorda)",
      html: renderCompositionChart(assessments) },
    { key: "waist", title: "Cintura", html: renderAssessChart(assessments, "waist") }
  ].filter((c) => !c.html.includes("assess-chart-empty"));
  if (!charts.length) return "";
  return `<div class="assess-charts">${charts.map((c) =>
    `<figure class="assess-chart-figure"><figcaption>${aEsc(c.title)}</figcaption>${c.html}</figure>`).join("")}</div>`;
}

/* Postura do aluno: SÓ resumo sucinto + fotos compartilhadas
   rotuladas pelas 4 vistas. Nada técnico passa daqui. */
function renderPosturePhotos(photos) {
  if (!photos?.length) return "";
  return `<div class="assess-photos">${photos.map((p) =>
    `<figure><button type="button" class="assess-photo" data-action="zoom-gif" data-src="${aEsc(p.url)}" data-name="${aEsc(p.label)}" aria-label="Ampliar foto: ${aEsc(p.label)}"><img src="${aEsc(p.url)}" alt="Foto postural — ${aEsc(p.label)}" loading="lazy"></button><figcaption>${aEsc(p.label)}</figcaption></figure>`).join("")}</div>`;
}
function renderStudentPosture(assessments) {
  const items = (assessments || [])
    .filter((a) => a.studentSummary || (a.isPostural && a.photos.length))
    .sort((a, b) => b.dateValue - a.dateValue);
  if (!items.length) return "";
  return `<section class="card assess-card" aria-label="Postura">
    <h2>Postura</h2>
    ${items.map((a) => `<article class="assess-posture">
      ${a.dateLabel ? `<p class="assess-posture-date">${aEsc(a.dateLabel)}</p>` : ""}
      ${a.studentSummary ? a.studentSummary.split(/\n+/).filter(Boolean)
        .map((line) => `<p>${aEsc(line)}</p>`).join("")
        : `<p>Fotos compartilhadas pelo Tiago.</p>`}
      ${renderPosturePhotos(a.photos)}
    </article>`).join("")}
  </section>`;
}

function renderAssessmentDetail(a, audience = "student") {
  const admin = audience === "admin";
  const numbers = [
    ["Peso", aFmtUnit(a.weightKg, "kg")],
    ["Altura", a.heightM === null ? "—" : `${aFmt(a.heightM, 2)} m`],
    ["% de gordura", aFmtUnit(a.bodyFatPct, "%")],
    ["Massa magra", aFmtUnit(a.leanMassKg, "kg")],
    ["Massa gorda", aFmtUnit(a.fatMassKg, "kg")],
    ["IMC", aFmt(a.bmi, 1)],
    ["RCQ", aFmt(a.waistHipRatio, 2)],
    ["Cintura/altura", aFmt(a.waistHeightRatio, 2)]
  ].filter(([, v]) => v !== "—");
  const sections = [];
  if (numbers.length) {
    sections.push(`<div class="assess-detail-section"><h4>Números da avaliação</h4>
      ${aKvList(numbers.map(([label, value]) => ({ label, value })))}</div>`);
  }
  const perimeters = aNumericEntries(a.perimeters, "cm");
  if (perimeters.length) {
    sections.push(`<div class="assess-detail-section"><h4>Perímetros</h4>${aKvList(perimeters)}</div>`);
  }
  /* Dobras e fórmula: só painel. O aluno vê a planilha resumida. */
  if (admin) {
    const skinfolds = aNumericEntries(a.skinfolds, "mm");
    if (skinfolds.length) {
      sections.push(`<div class="assess-detail-section"><h4>Dobras cutâneas (só para você)</h4>${aKvList(skinfolds)}</div>`);
    }
  }
  if (a.classifications.length) {
    const refs = [...new Set(a.classifications.map((c) => c.reference).filter(Boolean))];
    sections.push(`<div class="assess-detail-section"><h4>Classificações</h4>
      <ul class="assess-classifications">${a.classifications.map((c) =>
        `<li><strong>${aEsc(c.label)}:</strong> ${aEsc(c.value)}
          <span class="assess-chip tone-${aClassificationScale(c).tone}">${aEsc(aClassificationChipText(c))}${c.reference ? `<sup>${refs.indexOf(c.reference) + 1}</sup>` : ""}</span></li>`).join("")}</ul>
      ${refs.length ? `<div class="assess-footnotes">${refs.map((r, i) =>
        `<p><sup>${i + 1}</sup> Referência: ${aEsc(r)}</p>`).join("")}</div>` : ""}</div>`);
  }
  a.groups.forEach((g) => {
    sections.push(`<div class="assess-detail-section"><h4>${aEsc(g.title)}</h4>${aKvList(g.entries)}</div>`);
  });
  a.extra.forEach((g) => {
    sections.push(`<div class="assess-detail-section"><h4>${aEsc(g.title)}</h4>${aKvList(g.entries)}</div>`);
  });
  if (admin) {
    if (a.studentSummary) {
      sections.push(`<div class="assess-detail-section assess-student-summary">
        <h4>Resumo que o aluno vê</h4>
        ${a.studentSummary.split(/\n+/).filter(Boolean).map((line) => `<p>${aEsc(line)}</p>`).join("")}</div>`);
    }
    const technical = [...(a.posturalTechnical || [])];
    (a.technicalExtra || []).forEach((g) => g.entries.forEach((e) =>
      technical.push({ label: `${g.title} — ${e.label}`, value: e.value })));
    if (a.isPostural && a.conclusion &&
        !technical.some((t) => t.value === a.conclusion)) {
      technical.push({ label: "Conclusão técnica", value: a.conclusion });
    }
    if (a.notes && !technical.some((t) => t.value === a.notes)) {
      technical.push({ label: "Observações (notes)", value: a.notes });
    }
    if (technical.length) {
      sections.push(`<div class="assess-detail-section assess-technical">
        <h4>Dados técnicos — só para você</h4>
        <p class="small muted">Desvios, corretivos, métricas, conclusão técnica e observações não aparecem para o aluno.</p>
        ${aKvList(technical)}</div>`);
    }
  } else if (a.studentSummary) {
    sections.push(`<div class="assess-detail-section"><h4>Postura — resumo</h4>
      ${a.studentSummary.split(/\n+/).filter(Boolean).map((line) => `<p>${aEsc(line)}</p>`).join("")}</div>`);
  }
  if (a.photos.length) {
    sections.push(`<div class="assess-detail-section"><h4>Fotos compartilhadas</h4>
      ${renderPosturePhotos(a.photos)}</div>`);
  }
  /* Conclusão corporal aprovada pode ir ao aluno; conclusão postural
     é técnica e fica só no painel. Notes nunca vão ao aluno. */
  if (a.conclusion && (admin ? !a.isPostural : !a.isPostural)) {
    sections.push(`<div class="assess-detail-section"><h4>Conclusão</h4><p>${aEsc(a.conclusion)}</p></div>`);
  }
  if (!sections.length) {
    sections.push(admin
      ? `<p>Sem detalhes registrados nesta avaliação.</p>`
      : `<p>Os detalhes desta avaliação ainda não foram registrados aqui. Fala com o Tiago.</p>`);
  }
  return sections.join("");
}

function renderAssessmentHistory(assessments, audience = "student") {
  const admin = audience === "admin";
  return `<section class="card assess-card" aria-label="Histórico de avaliações">
    <h2>Histórico de avaliações</h2>
    <p>${admin
      ? "Todas as avaliações, da mais recente para a mais antiga, com a visão completa do painel."
      : "Todas as tuas avaliações, da mais recente para a mais antiga. Toca numa avaliação para ver os detalhes dela."}</p>
    <div class="assess-history">
    ${assessments.map((a, i) => {
      const chips = [
        a.weightKg !== null ? aFmtUnit(a.weightKg, "kg") : "",
        a.bodyFatPct !== null ? `${aFmt(a.bodyFatPct, 1)}% de gordura` : ""
      ].filter(Boolean);
      return `<details class="assess-item" ${i === 0 ? "open" : ""}>
        <summary>
          <span class="assess-item-main"><strong>${aEsc(a.dateLabel || "Sem data")}</strong><span>${aEsc(a.label)}</span></span>
          ${chips.length ? `<span class="assess-item-chips">${chips.map((c) => `<span class="badge">${aEsc(c)}</span>`).join("")}</span>` : ""}
        </summary>
        <div class="assess-detail">${renderAssessmentDetail(a, audience)}</div>
      </details>`;
    }).join("")}
    </div>
  </section>`;
}

function renderAssessmentReports(reports, opts = {}) {
  if (!reports.length) return "";
  const rowsFor = (selected) => {
    const rows = [
      { label: "Peso", unit: "kg", decimals: 1, get: (a) => a.weightKg },
      { label: "% de gordura", unit: "%", decimals: 1, get: (a) => a.bodyFatPct, betterWhen: "down" },
      { label: "Massa magra", unit: "kg", decimals: 1, get: (a) => a.leanMassKg, betterWhen: "up" },
      { label: "Massa gorda", unit: "kg", decimals: 1, get: (a) => a.fatMassKg, betterWhen: "down" },
      { label: "IMC", unit: "", decimals: 1, get: (a) => a.bmi },
      { label: "RCQ", unit: "", decimals: 2, get: (a) => a.waistHipRatio, betterWhen: "down" },
      { label: "Cintura/altura", unit: "", decimals: 2, get: (a) => a.waistHeightRatio, betterWhen: "down" }
    ];
    const perimeterKeys = [];
    selected.forEach((a) => Object.keys(a.perimeters).forEach((k) => {
      if (!perimeterKeys.includes(k)) perimeterKeys.push(k);
    }));
    const order = ["cintura", "abdomen", "quadril"];
    perimeterKeys.sort((a, b) =>
      (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) -
      (order.indexOf(b) < 0 ? 99 : order.indexOf(b)) || a.localeCompare(b));
    perimeterKeys.forEach((k) => rows.push({
      label: aLabel(k), unit: "cm", decimals: 1,
      betterWhen: ["cintura", "abdomen"].includes(k) ? "down" : null,
      get: (a) => a.perimeters[k]?.value ?? null
    }));
    return rows
      .map((row) => ({ ...row, values: selected.map((a) => row.get(a)) }))
      .filter((row) => row.values.some((v) => v !== null && v !== undefined));
  };
  return `<section class="card assess-card" aria-label="Relatórios do Tiago">
    <h2>Relatórios do Tiago</h2>
    <p>Relatórios montados e aprovados pelo Tiago, comparando as avaliações que ele escolheu.</p>
    ${reports.map((report) => {
      const selected = report.assessments;
      const rows = rowsFor(selected);
      const table = selected.length && rows.length ? `
        <div class="table-wrap assess-table-wrap"><table class="assess-table">
          <thead><tr><th>Medida</th>${selected.map((a) =>
            `<th>${aEsc(a.dateLabel || a.label)}</th>`).join("")}${selected.length > 1 ? "<th>Variação</th>" : ""}</tr></thead>
          <tbody>${rows.map((row) => {
            const first = row.values[0], last = row.values[row.values.length - 1];
            const delta = selected.length > 1 && first !== null && first !== undefined &&
              last !== null && last !== undefined ? last - first : null;
            const presentation = aDeltaPresentation(delta, row.betterWhen);
            return `<tr><td>${aEsc(row.label)}</td>${row.values.map((v) =>
              `<td>${aEsc(aFmtUnit(v, row.unit, row.decimals))}</td>`).join("")}${selected.length > 1 ? `<td class="assess-delta tone-${presentation.tone}">${delta === null ? "—" : `<span aria-hidden="true">${presentation.arrow}</span> <strong>${aEsc(aFmtDelta(delta, row.unit, row.decimals))}</strong>`}</td>` : ""}</tr>`;
          }).join("")}</tbody>
        </table></div>` : "";
      const posture = renderStudentPosture(selected);
      return `<article class="assess-report">
        <h3>${aEsc(report.title)}</h3>
        ${report.period ? `<p class="assess-report-period">${aEsc(report.period)}</p>` : ""}
        ${report.summary ? `<p>${aEsc(report.summary)}</p>` : ""}
        ${table}
        ${posture}
        ${report.nextSteps.length ? `<h4>Próximos passos</h4>
          <ul class="assess-next-steps">${report.nextSteps.map((s) => `<li>${aEsc(s)}</li>`).join("")}</ul>` : ""}
        <div class="assess-report-actions">
          <button type="button" class="btn red small" data-action="generate-report-pdf"
            data-report-id="${aEsc(report.id)}" data-source="${aEsc(opts.source || "student")}">Gerar PDF do relatório</button>
          <button type="button" class="btn ghost small" data-action="share-report"
            data-report-id="${aEsc(report.id)}" data-source="${aEsc(opts.source || "student")}">Compartilhar</button>
        </div>
        <p class="small muted">O PDF traz só a versão do aluno. Na tela de impressão, escolhe “Salvar como PDF”.</p>
      </article>`;
    }).join("")}
  </section>`;
}

function renderAssessmentsHtml(data, metricKey = "weight", opts = {}) {
  const assessments = data?.assessments || [];
  const reports = data?.reports || [];
  const disclaimer = `<p class="assess-disclaimer">${aEsc(ASSESS_DISCLAIMER)}</p>`;
  if (!assessments.length && !reports.length) {
    return `<section class="card assess-card assess-empty" aria-label="Avaliações">
      <h2>Avaliações</h2>
      <p>${aEsc(ASSESS_EMPTY_MESSAGE)}</p>
    </section>${disclaimer}`;
  }
  const evolution = assessmentEvolution(assessments);
  const betterWhen = { weight: null, body_fat: "down", lean_mass: "up", fat_mass: "down" };
  const evolutionHtml = evolution.length ? `<section class="card assess-card" aria-label="Tua evolução">
      <h2>Tua evolução</h2>
      <div class="assess-evolution">
        ${evolution.map((card) => {
          const presentation = aDeltaPresentation(card.delta, betterWhen[card.key]);
          return `<article class="assess-evolution-card">
          <span class="assess-evolution-label">${aEsc(card.label)}</span>
          <strong>${aEsc(aFmtUnit(card.latest, card.unit, card.decimals))}</strong>
          <span class="assess-evolution-delta tone-${presentation.tone}">${card.delta === null
            ? "primeira avaliação registrada"
            : `<span aria-hidden="true">${presentation.arrow}</span> ${aEsc(aFmtDelta(card.delta, card.unit, card.decimals))} desde ${aEsc(card.firstDateLabel)}`}</span>
          <span class="assess-evolution-date">última em ${aEsc(card.latestDateLabel)}</span>
        </article>`;
        }).join("")}
      </div>
      ${renderAssessCharts(assessments)}
    </section>` : "";
  return `${evolutionHtml}
  ${renderAnthropometrySheet(assessments, "student")}
  ${renderClassificationRulers(assessments)}
  ${renderStudentPosture(assessments)}
  ${renderAssessmentReports(reports, { source: "student", studentName: opts.studentName })}
  ${assessments.length ? renderAssessmentHistory(assessments, "student") : ""}
  ${disclaimer}`;
}

/* PDF do relatório do aluno sem biblioteca externa: documento HTML
   A4 limpo, com marca TE, aberto para imprimir/salvar como PDF e
   compartilhar pela tela do navegador. Conteúdo = versão do aluno
   apenas (planilha resumida, sem dobras/fórmula, postura só com o
   resumo sucinto e fotos compartilhadas). */
function studentReportShareText(report, studentName = "") {
  const lines = [
    `Relatório de avaliação${studentName ? ` — ${studentName}` : ""}`,
    report?.title || "Relatório do Tiago",
    report?.period || "",
    report?.summary || "",
    ...(report?.nextSteps?.length
      ? ["Próximos passos:", ...report.nextSteps.map((s) => `- ${s}`)] : []),
    "Tiago Echer Personal Trainer"
  ];
  return lines.filter(Boolean).join("\n");
}
function buildStudentReportPdfHtml(report, opts = {}) {
  const selected = report?.assessments || [];
  const studentName = String(opts.studentName || "").trim();
  const generatedLabel = String(opts.generatedLabel || "").trim();
  const sheet = renderAnthropometrySheet(selected, "student", "Antropometria");
  const charts = renderAssessCharts(selected);
  const rulers = renderClassificationRulers(selected);
  const posture = renderStudentPosture(selected);
  const autoPrint = opts.autoPrint
    ? `<script>window.addEventListener("load",function(){setTimeout(function(){window.print();},400);});<\/script>`
    : "";
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${aEsc(report?.title || "Relatório de avaliação")} — Tiago Echer Personal Trainer</title>
<style>
@page{size:A4;margin:14mm 12mm}
*{box-sizing:border-box}
body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#1c1c1c;background:#fff;font-size:11pt;line-height:1.45}
.te-head{display:flex;align-items:center;gap:12px;border-bottom:4px solid #c8102e;padding-bottom:10px;margin-bottom:16px}
.te-logo{width:54px;height:54px;border-radius:12px;background:#171717;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:20pt;letter-spacing:.04em}
.te-brand strong{display:block;font-size:14pt;letter-spacing:.06em}
.te-brand span{color:#c8102e;font-size:8.5pt;font-weight:800;letter-spacing:.24em}
.te-head .te-meta{margin-left:auto;text-align:right;color:#555;font-size:9.5pt}
h1{font-size:17pt;margin:0 0 4px}h2{font-size:13pt;margin:20px 0 8px;border-bottom:1px solid #ddd;padding-bottom:4px}
h3{font-size:11.5pt;margin:14px 0 6px}h4{margin:12px 0 6px}
p{margin:6px 0;text-align:justify}
.card{border:0;box-shadow:none;margin:0;padding:0;background:#fff}
.assess-report-period{color:#c8102e;font-weight:800;text-align:left}
.table-wrap{overflow:visible;border:1px solid #ccc;border-radius:8px}
table{width:100%;border-collapse:collapse;font-size:9.5pt}
th,td{padding:6px;border-bottom:1px solid #e2e2e2;text-align:center;vertical-align:top}
th{background:#f2f2f2;text-align:center}
td:first-child,th:first-child,.assess-sheet-measure{text-align:left}
.assess-sheet-block th{background:#171717;color:#fff;text-align:left;letter-spacing:.04em}
.assess-sheet-unit{color:#666;font-weight:400}
.assess-chip{display:inline-block;margin-left:5px;padding:1px 7px;border-radius:999px;border:1px solid #bbb;font-size:8pt;font-weight:800;white-space:nowrap}
.assess-chip.tone-good{border-color:#0b8043;color:#0b5c30;background:#e7f4ec}
.assess-chip.tone-attention{border-color:#c98a00;color:#7a5200;background:#fff4d6}
.assess-chip.tone-bad{border-color:#c8102e;color:#8f0b21;background:#fdecec}
.assess-delta.tone-good{color:#0b5c30}.assess-delta.tone-attention{color:#8f0b21}
.assess-footnotes p{font-size:8.5pt;color:#555;text-align:left;margin:3px 0}
.assess-charts{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.assess-chart-figure{margin:0;break-inside:avoid}
.assess-chart-figure figcaption{font-weight:800;margin-bottom:5px}
.assess-chart{width:100%;height:auto;background:#fff;border:1px solid #ddd;border-radius:8px}
.assess-chart-line{fill:none;stroke:#c8102e;stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round}
.assess-chart-dot{fill:#c8102e;stroke:#fff;stroke-width:1.5}
.assess-chart-axis{stroke:#bbb;stroke-width:1}
.assess-chart-value{fill:#1c1c1c;font-size:11px;font-weight:800}
.assess-chart-date{fill:#666;font-size:10px;font-weight:700}
.assess-bar-lean{fill:#0b8043}.assess-bar-fat{fill:#e5484d}
.assess-chart-legend{font-size:9pt;color:#444;text-align:left}
.assess-swatch{display:inline-block;width:11px;height:11px;border-radius:3px;margin:0 4px 0 10px;vertical-align:-1px}
.assess-swatch:first-child{margin-left:0}.assess-swatch.lean{background:#0b8043}.assess-swatch.fat{background:#e5484d}
.assess-ruler-row{margin:12px 0;break-inside:avoid}
.assess-ruler-head{display:flex;justify-content:space-between;gap:10px;align-items:center}
.assess-ruler{position:relative;display:flex;height:14px;border-radius:999px;overflow:visible;margin-top:7px}
.assess-ruler-seg{flex:1}.seg-low{background:#f3d38a;border-radius:999px 0 0 999px}
.seg-normal{background:#9fd3ae}.seg-high{background:#f2a3ab;border-radius:0 999px 999px 0}
.assess-ruler-marker{position:absolute;top:50%;width:16px;height:16px;border-radius:50%;background:#171717;border:3px solid #fff;box-shadow:0 0 0 1px #999;transform:translate(-50%,-50%)}
.assess-ruler-labels{display:flex;justify-content:space-between;color:#666;font-size:8.5pt;font-weight:700;margin-top:3px}
.assess-photos{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
.assess-photos figure{margin:0;text-align:center}
.assess-photo{display:block;width:100%;padding:0;border:1px solid #ddd;border-radius:8px;background:#fff;overflow:hidden}
.assess-photo img{width:100%;aspect-ratio:3/4;object-fit:cover;display:block}
.assess-photos figcaption{color:#444;font-size:9pt;font-weight:700;margin-top:4px}
.assess-posture-date{color:#c8102e;font-weight:800;text-align:left}
.assess-next-steps{margin:6px 0;padding-left:20px}
.te-foot{margin-top:24px;border-top:2px solid #171717;padding-top:8px;color:#555;font-size:8.5pt}
@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}.assess-sheet-card,.assess-card{break-inside:auto}tr{break-inside:avoid}}
</style></head><body>
<header class="te-head"><div class="te-logo" aria-hidden="true">TE</div>
  <div class="te-brand"><strong>TIAGO ECHER</strong><span>PERSONAL TRAINER</span></div>
  <div class="te-meta">${studentName ? `<div><strong>${aEsc(studentName)}</strong></div>` : ""}
  ${generatedLabel ? `<div>${aEsc(generatedLabel)}</div>` : ""}</div>
</header>
<main>
  <h1>${aEsc(report?.title || "Relatório de avaliação")}</h1>
  ${report?.period ? `<p class="assess-report-period">${aEsc(report.period)}</p>` : ""}
  ${report?.summary ? `<p>${aEsc(report.summary)}</p>` : ""}
  ${charts ? `<h2>Evolução</h2>${charts}` : ""}
  ${sheet}
  ${rulers}
  ${posture}
  ${report?.nextSteps?.length ? `<h2>Próximos passos</h2>
    <ul class="assess-next-steps">${report.nextSteps.map((s) => `<li>${aEsc(s)}</li>`).join("")}</ul>` : ""}
</main>
<footer class="te-foot"><p>${aEsc(ASSESS_DISCLAIMER)}</p>
<p>Relatório gerado no portal Treino TE — Tiago Echer Personal Trainer, Caxias do Sul.</p></footer>
${autoPrint}
</body></html>`;
}
/* ASSESSMENTS-END */

/* Aba principal do aluno: Capa | Treino | Meus dados | Avaliações. Instalar/Sair ficam aqui
   para valer nas duas abas; o fluxo de treino (bi-set/PSE/vídeo) não muda. */
function renderStudentMainTabs() {
  return `<div class="row spread student-main-row">
    <div class="tabs student-main-tabs" role="tablist" aria-label="Área do aluno">
      <button type="button" class="tab ${state.studentTab === "capa" ? "active" : ""}"
              data-action="set-student-tab" data-tab="capa"
              aria-pressed="${state.studentTab === "capa"}">Capa</button>
      <button type="button" class="tab ${state.studentTab === "treino" ? "active" : ""}"
              data-action="set-student-tab" data-tab="treino"
              aria-pressed="${state.studentTab === "treino"}">Treino</button>
      <button type="button" class="tab ${state.studentTab === "dados" ? "active" : ""}"
              data-action="set-student-tab" data-tab="dados"
              aria-pressed="${state.studentTab === "dados"}">Meus dados${state.myData.pending ? " •" : ""}</button>
      <button type="button" class="tab ${state.studentTab === "avaliacoes" ? "active" : ""}"
              data-action="set-student-tab" data-tab="avaliacoes"
              aria-pressed="${state.studentTab === "avaliacoes"}">Avaliações</button>
    </div>
    <div class="row" style="gap:8px;align-items:flex-start">
      ${renderInstallButton()}
      <button class="btn ghost small" data-action="student-logout">Sair</button>
    </div>
  </div>`;
}

function renderAssessmentsTab() {
  const a = state.assessments;
  if (a.status === "loading" || a.status === "idle") {
    return `<section class="card assess-card" aria-label="Avaliações">
      <h2>Avaliações</h2><p>Carregando tuas avaliações…</p></section>`;
  }
  if (a.status === "error") {
    return `<section class="card assess-card" aria-label="Avaliações">
      <h2>Avaliações</h2>
      <p>Não foi possível carregar tuas avaliações agora. Confere a conexão e tenta de novo; se continuar, fala com o Tiago.</p>
      <button class="btn red small" data-action="retry-assessments">Tentar de novo</button>
    </section>`;
  }
  return renderAssessmentsHtml(a.data, state.assessmentMetric,
    {studentName: state.portal?.student?.name || ""});
}

/* Avaliações só são buscadas ao abrir a aba (lazy): login e treino não
   dependem da RPC student_get_assessments. Se o portal já trouxer
   avaliações embutidas, elas são usadas sem nova chamada. */
async function loadAssessments(force = false) {
  if (state.assessments.status === "loading") return;
  if (state.assessments.status === "ready" && !force) return;
  const code = state.accessCode;
  state.assessments = {status: "loading", data: state.assessments.data, error: ""};
  render();
  try {
    let payload;
    if (state.portal && (state.portal.assessments || state.portal.avaliacoes ||
        state.portal.reports || state.portal.relatorios)) {
      payload = state.portal;
    } else if (BACKEND) {
      const {data, error} = await sb.rpc("student_get_assessments", {p_access_code: code});
      if (error) throw error;
      payload = data;
    } else {
      payload = demoAssessmentsPayload(code);
    }
    if (state.accessCode !== code || !state.portal) return;
    state.assessments = {status: "ready", data: normalizeAssessmentsPayload(payload), error: ""};
  } catch (_) {
    if (state.accessCode !== code || !state.portal) return;
    state.assessments = {status: "error", data: null, error: "load-failed"};
  }
  render();
}

/* Demonstração local: avaliações de exemplo SÓ para o Aluno Teste
   (TE-DEMO), para aprovar a tela. Qualquer outro código da demo (ex.:
   Daiane) vê o estado vazio amigável. Na publicação o código demo é
   esvaziado e o backend está ligado, então nada disto aparece. */
function demoAssessmentsPayload(code) {
  if (!DEMO_CODE || code !== DEMO_CODE) return {assessments: [], reports: []};
  const corporal = (id, assessed_on, weight_kg, body_fat_pct, lean_mass_kg,
      fat_mass_kg, bmi, waist_hip_ratio, perimeters, dobras, conclusion) => ({
    id, type: "corporal", assessed_on, weight_kg, height_m: 1.78,
    body_fat_pct, lean_mass_kg, fat_mass_kg, bmi, waist_hip_ratio,
    data: {
      perimetros: perimeters,
      dobras_cutaneas: dobras,
      classificacoes: [
        {key: "imc", label: "IMC", value: `${String(bmi).replace(".", ",")} — ${bmi >= 25 ? "sobrepeso" : "peso adequado"}`},
        {key: "bodyFat", label: "% de gordura", value: `${String(body_fat_pct).replace(".", ",")}% — ${body_fat_pct > 22 ? "acima do ideal" : "bom"}`},
        {key: "rcq", label: "RCQ", value: `${String(waist_hip_ratio).replace(".", ",")} — ${waist_hip_ratio > 0.9 ? "risco moderado" : "adequado"}`},
        {key: "cintura", label: "Cintura", value: `${perimeters.cintura} cm — ${perimeters.cintura >= 94 ? "atenção" : "adequado"}`},
        {key: "cinturaAltura", label: "Cintura/altura",
         value: `${(perimeters.cintura / 178).toFixed(2).replace(".", ",")} — ${perimeters.cintura / 178 >= 0.5 ? "atenção" : "adequado"}`}
      ]
    },
    conclusion,
    notes: "Avaliação de exemplo da demonstração local."
  });
  return {
    assessments: [
      corporal("demo-corporal-1", "2026-08-10", 86.4, 25.5, 64.4, 22.0, 27.3, 0.92,
        {cintura: 94, abdomen: 98, quadril: 102, peito: 104, braco_direito: 36, coxa_direita: 60},
        {triceps: 16, subescapular: 20, suprailiaca: 24, abdominal: 30, coxa: 18},
        "Ponto de partida: reduzir gordura mantendo a massa magra."),
      corporal("demo-corporal-2", "2026-10-12", 83.1, 22.8, 64.2, 18.9, 26.2, 0.89,
        {cintura: 89, abdomen: 93, quadril: 100, peito: 103, braco_direito: 36, coxa_direita: 59},
        {triceps: 14, subescapular: 17, suprailiaca: 20, abdominal: 25, coxa: 16},
        "Boa redução de gordura com massa magra praticamente mantida."),
      corporal("demo-corporal-3", "2026-12-14", 80.8, 20.6, 64.2, 16.6, 25.5, 0.86,
        {cintura: 85, abdomen: 89, quadril: 99, peito: 102, braco_direito: 35.5, coxa_direita: 58},
        {triceps: 12, subescapular: 15, suprailiaca: 17, abdominal: 21, coxa: 14},
        "Evolução consistente: menos gordura, cintura menor e força subindo."),
      {
        id: "demo-forca-1", type: "forca", assessed_on: "2026-12-14",
        data: {
          forca: [
            {exercicio: "Supino reto", um_rm_kg: 80},
            {exercicio: "Agachamento livre", um_rm_kg: 110},
            {exercicio: "Levantamento terra", um_rm_kg: 140}
          ],
          rml: [
            {teste: "Flexões de braço", valor: 18},
            {teste: "Abdominal em 1 min", valor: 32}
          ]
        },
        conclusion: "Base de força boa para o próximo microciclo."
      },
      {
        id: "demo-postural-1", type: "postural", assessed_on: "2026-12-14",
        data: {postural: {
          studentSummary: "Postura em evolução: ombros e quadril mais alinhados. Segue o trabalho de mobilidade e fortalecimento do plano.",
          desvios: "Leve protusão de ombros (dado técnico da demonstração)",
          corretivos: "Remada e mobilidade torácica (só para o Tiago)",
          metricas: {ombro_direito_graus: 12}
        }},
        photos: ["frente", "costas", "direita", "esquerda"].map((view) => ({
          url: "assets/logo-te-simbolo.png", view, shared: true})),
        conclusion: "Conclusão técnica da demonstração — o aluno não vê.",
        notes: "Observação técnica da demonstração — o aluno não vê."
      },
      {
        id: "demo-flex-1", type: "flexibilidade", assessed_on: "2026-12-14",
        data: {flexibilidade: [{teste: "Sentar e alcançar", valor: "24 cm"}]}
      }
    ],
    reports: [
      {
        id: "demo-relatorio-1", status: "approved",
        title: "Evolução de agosto a dezembro",
        period_label: "10/08/2026 a 14/12/2026",
        summary: "Exemplo de relatório aprovado: gordura e cintura em queda, massa magra mantida.",
        assessment_ids: ["demo-corporal-1", "demo-corporal-3"],
        next_steps: [
          "Manter o déficit leve e a proteína do plano.",
          "Progredir cargas nos básicos conforme o 1RM.",
          "Reavaliar em 12 semanas."
        ]
      },
      {
        id: "demo-relatorio-rascunho", status: "rascunho",
        title: "Rascunho que o aluno não vê",
        assessment_ids: ["demo-corporal-2"],
        next_steps: ["Não mostrar."]
      }
    ]
  };
}

function renderRecovery() {
  const r = state.recovery || {status:"error",message:"Link inválido.",busy:false};
  if (r.status === "error") {
    return `
    <section class="hero"><h1>Definir nova senha</h1>
    <p>Não foi possível usar este link.</p></section>
    <section class="card" style="max-width:560px;margin:22px auto">
      <h2>Link expirado ou inválido</h2>
      <p>${esc(r.message || "Este link expirou ou já foi usado. Peça um novo link de recuperação e abra o e-mail mais recente.")}</p>
      <a class="btn red" href="#/admin">Ir para o login do painel</a>
    </section>`;
  }
  return `
  <section class="hero"><h1>Definir nova senha</h1>
  <p>Escolha a senha do painel do Tiago. Depois de salvar, entre com ela no painel.</p></section>
  <section class="card" style="max-width:560px;margin:22px auto">
    <h2>Nova senha</h2>
    <label for="recovery-password">Nova senha</label>
    <input id="recovery-password" type="password" autocomplete="new-password" minlength="6">
    <label for="recovery-password-confirm">Confirmar nova senha</label>
    <input id="recovery-password-confirm" type="password" autocomplete="new-password" minlength="6">
    <p class="muted small">Mínimo de 6 caracteres. Use uma senha que só você saiba.</p>
    ${r.message ? `<p class="small" role="alert">${esc(r.message)}</p>` : ""}
    <button class="btn red" data-action="recovery-save" ${r.busy ? "disabled" : ""}>${r.busy ? "Salvando..." : "Salvar nova senha"}</button>
  </section>`;
}

async function submitRecoveryPassword() {
  if (!state.recovery || state.recovery.busy) return;
  const password = $("#recovery-password")?.value || "";
  const confirm = $("#recovery-password-confirm")?.value || "";
  if (password.length < 6) {
    state.recovery.message = "A senha precisa ter pelo menos 6 caracteres.";
    render(); return;
  }
  if (password !== confirm) {
    state.recovery.message = "As senhas não conferem. Digite a mesma senha nos dois campos.";
    render(); return;
  }
  if (!BACKEND) {
    state.recovery = {status:"error",busy:false,
      message:"O portal não está conectado ao Supabase neste endereço, então não dá para salvar a senha aqui."};
    render(); return;
  }
  state.recovery.busy = true;
  state.recovery.message = "";
  render();
  try {
    /* Garante a sessão do link antes de gravar: o supabase-js pode ainda
       não ter processado o hash quando a tela abre. */
    const accessToken = AUTH_PARAMS.get("access_token");
    const refreshToken = AUTH_PARAMS.get("refresh_token");
    if (accessToken && refreshToken) {
      const {error:sessionError} = await sb.auth.setSession({
        access_token: accessToken, refresh_token: refreshToken
      });
      if (sessionError) throw sessionError;
    }
    const {error} = await sb.auth.updateUser({password});
    if (error) throw error;
    await sb.auth.signOut();
    state.adminUser = null;
    state.adminData = null;
    state.recovery = null;
    state.adminNotice = "Senha definida com sucesso. Entre com seu e-mail e a nova senha.";
    state.route = "admin";
    history.replaceState(null, "", location.pathname + location.search + "#/admin");
    render();
    toast("Senha definida com sucesso. Entre no painel com a nova senha.");
  } catch (e) {
    state.recovery.busy = false;
    const msg = String(e?.message || "");
    state.recovery.message = /expired|invalid|otp|token/i.test(msg)
      ? "Este link expirou ou já foi usado. Peça um novo link de recuperação e abra o e-mail mais recente."
      : `Não foi possível salvar a senha: ${msg || "tente de novo."}`;
    render();
  }
}

function adminLoggedIn() { return BACKEND ? Boolean(state.adminUser) : state.adminDemo; }

/* ADMIN-FILE-START — funções puras da ficha do aluno no painel (sem DOM),
   testadas em tests/admin-file.test.mjs com mock do Supabase.
   Contrato (frente A cria a tabela): public.student_files com gest_id
   (PK), student_id (uuid|null), active, name, modality, birth_date,
   whatsapp, email, objective, weekly_frequency, monthly_fee, due_day,
   profile jsonb, anamnesis jsonb, updated_at, gest_synced_at.
   anamnesis jsonb espelha o GEST_TE (slug tiago-echer-personal), no
   formato da frente A: { data: {address, cpf, weeklyFrequency,
     lastMedicalVisit, surgery, surgeryDetail, fracture, fractureDetail,
     diabetesType1, cardiovascularDisease, cardiovascularDetail, weightKg,
     heightCm, tmbKcal, healthPlan, bpSystolic, bpDiastolic,
     fastingGlucose, restingHr, hypertension:{has,medication},
     diabetes:{has,medication}, cholesterol:{has,medication},
     psychiatric:{has,detail,subtypes,medication}, activityLevel, smoker,
     cigarettesPerDay, stressed, alcohol, alcoholFrequency,
     alcoholQuantity, otherInfo},
     parqAnswers: [true|false|null x7], parqDate: "AAAA-MM-DD",
     updatedAt, formPresent,
     texts: {medication, examsClearance, adherence, anamnesis,
       healthHistory, surgeries, ...} }
   weekly_frequency é integer 1-7, monthly_fee é numeric em reais e
   objective é o goal do GEST. profile jsonb traz os demais campos de
   cadastro nas chaves originais (nickname, sex, plan, startDate,
   paymentMethod, packageTotal/Done/Absences/Makeups, notes).
   Leitura defensiva: aceita aliases (parq_answers/parq, parq_date,
   textos na raiz ou em pt) e data "achatado" na raiz; ao salvar,
   preserva campos não editados e atualiza os aliases que já existiam.
   Cada informação aparece uma vez só (regra do Tiago): medicação é lista
   única em Patologias (a anotada por patologia é reunida nela e limpa,
   como no GEST_TE), otherInfo é reunido nas observações, e a frequência
   semanal mora no Cadastro (weekly_frequency) — o espelho
   data.weeklyFrequency é sincronizado ao salvar o cadastro.
   Sim/não é tri-estado: null = "não registrado — confirmar", nunca
   presumido como "não". PAR-Q com qualquer SIM = alerta. */
const ADMIN_PARQ_QUESTIONS = [
  "Algum médico já disse que você tem um problema de coração ou pressão alta E que só deveria fazer atividade física supervisionada por um profissional de saúde?",
  "Você sente dor no peito quando faz atividade física?",
  "No último mês, você sentiu dor no peito em repouso (sem estar fazendo atividade física)?",
  "Você perde o equilíbrio por causa de tontura ou já perdeu a consciência (desmaiou)?",
  "Você tem algum problema ósseo ou articular (por exemplo, nas costas, no joelho ou no quadril) que poderia piorar com a atividade física?",
  "Você toma atualmente algum medicamento para pressão arterial ou para o coração?",
  "Você conhece algum outro motivo pelo qual não deveria fazer atividade física?"
];
const ADMIN_PSYCH_SUBTYPES = ["TA", "TMAD", "TD", "THB", "TDAH", "TPB", "TEA"];
const ADMIN_ACTIVITY_LEVELS = [
  "Sedentário", "Levemente ativo", "Moderadamente ativo", "Muito ativo", "Atleta"
];
const ADMIN_ANAM_SECTIONS = [
  {id:"dados", label:"1 · Dados pessoais"},
  {id:"historico", label:"2 · Histórico de saúde"},
  {id:"saude", label:"3 · Informações de saúde"},
  {id:"patologias", label:"4 · Patologias"},
  {id:"habitos", label:"5 · Hábitos de vida"},
  {id:"parq", label:"6 · PAR-Q"},
  {id:"resumo", label:"7 · Resumo e observações"}
];
const ADMIN_EMPTY_ANAM_DATA = {
  address:"", cpf:"", weeklyFrequency:null,
  lastMedicalVisit:"", surgery:null, surgeryDetail:"",
  fracture:null, fractureDetail:"", diabetesType1:null,
  cardiovascularDisease:null, cardiovascularDetail:"",
  weightKg:null, heightCm:null, tmbKcal:null, healthPlan:"",
  bpSystolic:null, bpDiastolic:null, fastingGlucose:null, restingHr:null,
  hypertension:{has:null, medication:""},
  diabetes:{has:null, medication:""},
  cholesterol:{has:null, medication:""},
  psychiatric:{has:null, detail:"", subtypes:[], medication:""},
  activityLevel:"", smoker:null, cigarettesPerDay:null, stressed:null,
  alcohol:null, alcoholFrequency:"", alcoholQuantity:"", otherInfo:""
};
const adminClone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
function adminNormText(v) {
  return String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().trim();
}
/* Decimal brasileiro: "390,00", "1.234,56", "390.00", "R$ 390" -> número.
   Vazio -> null; texto inválido -> NaN (quem chama valida). */
function parseDecimalBR(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  let s = String(v).trim().replace(/R\$\s*/i, "").replace(/\s/g, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
function fmtMoneyBR(v) {
  const n = parseDecimalBR(v);
  if (n === null || Number.isNaN(n)) return "";
  return n.toFixed(2).replace(".", ",");
}

/* Lista do painel: junta alunos do portal (students, uuid) com as fichas
   do GEST_TE (student_files, gest_id). Ficha sem student_id (aluno ainda
   sem acesso ao portal) e aluno do portal sem ficha aparecem igual;
   ordenação por nome, sem diferenciar acento/caixa. */
function mergeStudentEntries(students, files) {
  const studentList = Array.isArray(students) ? students : [];
  const fileList = Array.isArray(files) ? files : [];
  const byId = new Map(studentList.map((s) => [String(s.id), s]));
  const linked = new Set();
  const entries = [];
  fileList.forEach((file) => {
    const student = file.student_id ? byId.get(String(file.student_id)) || null : null;
    if (student) linked.add(String(student.id));
    entries.push({
      key: student ? `s:${student.id}` : `f:${file.gest_id}`,
      gestId: file.gest_id ?? null,
      studentId: student ? student.id : (file.student_id || null),
      hasPortal: Boolean(student),
      file, student,
      name: String(file.name || student?.name || "Sem nome"),
      active: file.active !== null && file.active !== undefined
        ? Boolean(file.active) : Boolean(student?.active)
    });
  });
  studentList.forEach((student) => {
    if (linked.has(String(student.id))) return;
    entries.push({
      key: `s:${student.id}`, gestId: null, studentId: student.id,
      hasPortal: true, file: null, student,
      name: String(student.name || "Sem nome"), active: Boolean(student.active)
    });
  });
  return entries.sort((a, b) =>
    adminNormText(a.name).localeCompare(adminNormText(b.name), "pt-BR") ||
    String(a.key).localeCompare(String(b.key)));
}
function filterStudentEntries(entries, search, filter) {
  const q = adminNormText(search);
  return (Array.isArray(entries) ? entries : []).filter((e) => {
    if (filter === "ativos" && !e.active) return false;
    if (filter === "inativos" && e.active) return false;
    return !q || adminNormText(e.name).includes(q);
  });
}

/* Cadastro: validação leve + patch pronto para student_files.
   Campo opcional vazio vira null ("não registrado — confirmar" na tela),
   nunca valor inventado. */
function validateCadastro(draft) {
  const d = draft || {};
  const errors = [];
  const text = (v) => String(v ?? "").trim();
  const name = text(d.name);
  if (!name) errors.push("Informe o nome do aluno.");
  const email = text(d.email);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.push("E-mail inválido — confira o endereço ou deixe vazio.");
  }
  const whatsapp = text(d.whatsapp);
  if (whatsapp && whatsapp.replace(/\D/g, "").length < 8) {
    errors.push("WhatsApp muito curto — confira o número ou deixe vazio.");
  }
  const birth = text(d.birth_date);
  if (birth) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birth);
    const dt = m ? new Date(`${birth}T12:00:00`) : null;
    if (!m || Number.isNaN(dt.getTime()) || dt.getTime() > Date.now()) {
      errors.push("Data de nascimento inválida.");
    }
  }
  const intIn = (v, min, max, label) => {
    const s = text(v);
    if (!s) return null;
    const n = Number(s);
    if (!Number.isInteger(n) || n < min || n > max) {
      errors.push(`${label} deve ser um número inteiro entre ${min} e ${max}, ou ficar vazio.`);
      return null;
    }
    return n;
  };
  const weekly = intIn(d.weekly_frequency, 1, 7, "Frequência semanal");
  const dueDay = intIn(d.due_day, 1, 31, "Dia de vencimento");
  const fee = parseDecimalBR(d.monthly_fee);
  if (Number.isNaN(fee) || (fee !== null && fee < 0)) {
    errors.push("Mensalidade inválida — use vírgula decimal (ex.: 390,00) ou deixe vazio.");
  }
  return {
    errors,
    patch: {
      name,
      modality: text(d.modality) || null,
      birth_date: birth || null,
      whatsapp: whatsapp || null,
      email: email || null,
      objective: text(d.objective) || null,
      weekly_frequency: weekly,
      monthly_fee: Number.isNaN(fee) ? null : fee,
      due_day: dueDay,
      /* Não é coluna: saveCadastro grava em profile.billing_mode. */
      billing_mode: d.billing_mode === "pacote" ? "pacote" : "mensalidade",
      active: Boolean(d.active)
    }
  };
}

function adminMergeOnce(base, extra, label) {
  const b = String(base || "").trim();
  const e = String(extra || "").trim();
  if (!e || b.includes(e)) return String(base || "");
  if (!b) return e;
  return label ? `${b}\n\n${label}: ${e}` : `${b} · ${e}`;
}
function adminAnamDataSource(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  if (raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)) return raw.data;
  if (raw.form && typeof raw.form === "object" && !Array.isArray(raw.form)) return raw.form;
  const flatKeys = Object.keys(ADMIN_EMPTY_ANAM_DATA);
  if (flatKeys.some((k) => raw[k] !== undefined)) return raw;
  return {};
}
function normalizeAnamnesisDraft(raw) {
  const src = (raw && typeof raw === "object" && !Array.isArray(raw)) ? raw : {};
  const dataSrc = adminAnamDataSource(src);
  const data = {...adminClone(ADMIN_EMPTY_ANAM_DATA), ...adminClone(dataSrc)};
  ["hypertension", "diabetes", "cholesterol"].forEach((k) => {
    data[k] = {...ADMIN_EMPTY_ANAM_DATA[k],
      ...(dataSrc[k] && typeof dataSrc[k] === "object" ? dataSrc[k] : {})};
  });
  data.psychiatric = {...ADMIN_EMPTY_ANAM_DATA.psychiatric,
    ...(dataSrc.psychiatric && typeof dataSrc.psychiatric === "object"
      ? dataSrc.psychiatric : {})};
  if (!Array.isArray(data.psychiatric.subtypes)) data.psychiatric.subtypes = [];
  if (data.diabetes.has === false) data.diabetesType1 = false;
  const parqRaw = src.parq_answers ?? src.parqAnswers ?? src.parq ?? [];
  const parq = Array.from({length:7}, (_, i) =>
    Array.isArray(parqRaw) && typeof parqRaw[i] === "boolean" ? parqRaw[i] : null);
  /* Textos livres da ficha: moram em texts{} (frente A), com leitura
     defensiva da raiz/aliases. Reunidos como no GEST_TE, cada um num
     lugar só: medicação de cada patologia entra na lista única,
     surgeries entra no detalhe da cirurgia, healthHistory e otherInfo
     entram nas observações. */
  const texts = (src.texts && typeof src.texts === "object" && !Array.isArray(src.texts))
    ? src.texts : {};
  const pickText = (...keys) => {
    for (const k of keys) {
      if (texts[k] !== undefined && texts[k] !== null) return String(texts[k]);
      if (src[k] !== undefined && src[k] !== null) return String(src[k]);
    }
    return "";
  };
  let medication = pickText("medication", "medicacao");
  medication = adminMergeOnce(medication, data.hypertension.medication, "Hipertensão");
  medication = adminMergeOnce(medication, data.diabetes.medication, "Diabetes");
  medication = adminMergeOnce(medication, data.cholesterol.medication, "Colesterol");
  medication = adminMergeOnce(medication, data.psychiatric.medication, "Transtorno psiquiátrico");
  const surgeriesText = pickText("surgeries", "cirurgias");
  if (surgeriesText.trim()) {
    if (data.surgery === null || data.surgery === undefined) data.surgery = true;
    data.surgeryDetail = adminMergeOnce(data.surgeryDetail, surgeriesText);
  }
  let observations = pickText("observations", "observacoes", "anamnesis", "anamnesis_text");
  observations = adminMergeOnce(observations, pickText("healthHistory", "health_history"),
    "Patologias / histórico de saúde");
  observations = adminMergeOnce(observations, data.otherInfo, "Outras informações");
  return {
    data, parq,
    parqDate: String(src.parqDate ?? src.parq_date ?? ""),
    medication,
    examsClearance: pickText("examsClearance", "exams_clearance", "exames"),
    adherence: pickText("adherence", "adesao"),
    observations
  };
}
/* Monta o anamnesis jsonb para salvar: parte do original (preserva o que
   não é editado aqui, inclusive chaves desconhecidas), grava o rascunho
   no formato canônico e atualiza aliases que já existiam. */
function buildAnamnesisJson(original, draft) {
  const src = (original && typeof original === "object" && !Array.isArray(original))
    ? adminClone(original) : {};
  const origData = adminAnamDataSource(src);
  const flat = origData === src && Object.keys(ADMIN_EMPTY_ANAM_DATA)
    .some((k) => src[k] !== undefined);
  const data = {...adminClone(origData), ...adminClone(draft.data),
    otherInfo: "",
    hypertension: {...draft.data.hypertension, medication: ""},
    diabetes: {...draft.data.diabetes, medication: ""},
    cholesterol: {...draft.data.cholesterol, medication: ""},
    psychiatric: {...draft.data.psychiatric, medication: ""},
    diabetesType1: draft.data.diabetes.has === false ? false : draft.data.diabetesType1};
  /* Formato da frente A. Os textos já reunidos nos campos únicos não
     voltam duplicados: surgeries/healthHistory/otherInfo e a medicação
     por patologia são limpos, como no salvamento do GEST_TE. */
  const origTexts = (src.texts && typeof src.texts === "object" &&
    !Array.isArray(src.texts)) ? src.texts : {};
  const out = {...src, data,
    parqAnswers: [...draft.parq], parqDate: draft.parqDate || "",
    updatedAt: Date.now(), formPresent: true,
    texts: {...origTexts,
      medication: draft.medication || "",
      examsClearance: draft.examsClearance || "",
      adherence: draft.adherence || "",
      anamnesis: draft.observations || "",
      healthHistory: "", surgeries: ""}};
  if ("observations" in origTexts) out.texts.observations = draft.observations || "";
  if ("parq_answers" in src) out.parq_answers = [...draft.parq];
  if ("parq" in src) out.parq = [...draft.parq];
  if ("parq_date" in src) out.parq_date = draft.parqDate || "";
  if ("medication" in src) out.medication = draft.medication || "";
  if ("exams_clearance" in src) out.exams_clearance = draft.examsClearance || "";
  if ("examsClearance" in src) out.examsClearance = draft.examsClearance || "";
  if ("adherence" in src) out.adherence = draft.adherence || "";
  if ("observations" in src) out.observations = draft.observations || "";
  if (flat) Object.assign(out, adminClone(data));
  return out;
}
function anamnesisProgressAdmin(draft) {
  const d = draft.data;
  const checks = [
    String(d.address || "").trim() !== "", String(d.cpf || "").trim() !== "",
    d.weeklyFrequency != null,
    d.lastMedicalVisit !== "", d.surgery != null, d.fracture != null,
    d.diabetes.has === false || d.diabetesType1 != null,
    d.cardiovascularDisease != null,
    d.weightKg != null, d.heightCm != null, d.tmbKcal != null,
    String(d.healthPlan || "").trim() !== "",
    d.bpSystolic != null && d.bpDiastolic != null,
    d.fastingGlucose != null, d.restingHr != null,
    d.hypertension.has != null, d.diabetes.has != null,
    d.cholesterol.has != null, d.psychiatric.has != null,
    d.activityLevel !== "", d.smoker != null, d.stressed != null,
    d.alcohol != null,
    ...draft.parq.map((a) => a != null)
  ];
  const answered = checks.filter(Boolean).length;
  return {answered, total: checks.length,
    pct: Math.round((answered / checks.length) * 100)};
}
function adminFmtDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}
function anamnesisAlertsAdmin(draft) {
  const d = draft.data;
  const alerts = [];
  const yes = draft.parq.flatMap((a, i) => (a === true ? [i + 1] : []));
  if (yes.length) {
    alerts.push(`PAR-Q com SIM na(s) pergunta(s) ${yes.join(", ")}${draft.parqDate ? ` (respondido em ${adminFmtDay(draft.parqDate)})` : ""}: indicativo para avaliação/liberação médica antes de intensificar. Não é diagnóstico nem bloqueio automático — confira com o aluno e decida.`);
  }
  if (d.cardiovascularDisease) {
    alerts.push(`Doença cardiovascular registrada${d.cardiovascularDetail ? `: ${d.cardiovascularDetail}` : ""}. Confira acompanhamento, sintomas, medicação e liberação.`);
  }
  if (d.diabetesType1 || d.diabetes.has) {
    alerts.push("Diabetes registrado: confira tipo, controle, medicação e sintomas.");
  }
  if (d.hypertension.has) {
    alerts.push("Hipertensão registrada: confira controle, sintomas e intensidade.");
  }
  if ((d.hypertension.has || d.diabetes.has || d.cholesterol.has ||
       d.psychiatric.has) && !String(draft.medication || "").trim()) {
    alerts.push("Patologia registrada e medicação não registrada — confirmar a lista única de medicação em uso (se não usa nenhuma, escreva “não usa”).");
  }
  if (d.psychiatric.has) {
    alerts.push(`Transtorno psiquiátrico registrado${d.psychiatric.subtypes.length ? ` (${d.psychiatric.subtypes.join(", ")})` : ""}: confira acompanhamento, sem rotular.`);
  }
  if (d.surgery) {
    alerts.push(`Cirurgia registrada${d.surgeryDetail ? `: ${d.surgeryDetail}` : ""}. Confira quando foi, liberação e restrição vigente.`);
  }
  if (d.fracture) {
    alerts.push(`Fratura registrada${d.fractureDetail ? `: ${d.fractureDetail}` : ""}. Confira local, tempo e limitação atual.`);
  }
  if (d.bpSystolic != null && d.bpDiastolic != null &&
      (d.bpSystolic >= 140 || d.bpDiastolic >= 90)) {
    alerts.push(`PA de repouso registrada: ${d.bpSystolic}/${d.bpDiastolic} mmHg — confira a aferição e o controle antes de intensificar (valor registrado, sem diagnóstico).`);
  }
  if (d.fastingGlucose != null && d.fastingGlucose >= 126) {
    alerts.push(`Glicemia de jejum registrada: ${String(d.fastingGlucose).replace(".", ",")} mg/dL — confira exame e acompanhamento (valor registrado, sem diagnóstico).`);
  }
  if (d.smoker) {
    alerts.push(`Fumante${d.cigarettesPerDay != null ? ` (${d.cigarettesPerDay} cigarros/dia)` : ""}: considere na dosagem do aeróbio e da recuperação.`);
  }
  return alerts;
}
function parqSummaryAdmin(draft) {
  const answered = draft.parq.filter((a) => a != null).length;
  const yes = draft.parq.filter((a) => a === true).length;
  const when = draft.parqDate ? ` (${adminFmtDay(draft.parqDate)})` : "";
  if (answered === 0) return {answered, yes, level:"empty",
    text:"PAR-Q ainda não respondido: não registrado — confirmar com o aluno."};
  if (yes > 0) return {answered, yes, level:"alert",
    text:`Resultado do PAR-Q: ${yes} SIM em ${answered}/7 respostas${when}. Indicativo para avaliação/liberação médica antes de intensificar — decisão sua, sem diagnóstico nem bloqueio automático.`};
  if (answered === 7) return {answered, yes, level:"ok",
    text:`Resultado do PAR-Q: nenhum SIM nas 7 perguntas${when}. Sem alerta do questionário; a prescrição segue sua avaliação e a anamnese.`};
  return {answered, yes, level:"partial",
    text:`PAR-Q parcial: ${answered}/7 respondidas, nenhum SIM até aqui. Complete as restantes — o que falta é não registrado — confirmar.`};
}


/* Financeiro (Fase 2): mensalidade, pacote de aulas e avulsa.
   Regras do Tiago: caixinha de um toque pago/em aberto (verde/vermelho,
   totais contam o marcado); preço do pacote varia por aluno (campo
   editável, sem tabela fixa); aula dada desconta 1 do pacote e falta
   sem aviso também desconta 1; falta com aviso/reposição não desconta.
   Uso começa em jan/2027 (dez/2026 zerado). Nunca inventar mensalidade,
   preço ou tamanho de pacote: campo vazio é decisão dele. */
const FIN_FIRST_MONTH = "2027-01";
/* Atalhos definidos pelo Tiago (2026-12-26): pacote de 10 aulas vale
   60 dias, pacote de 20 vale 90 dias. Só preenchem o lançamento —
   total, validade, descrição e preço continuam editáveis. */
const FIN_PACKAGE_PRESETS = [
  {sessions: 10, validDays: 60, label: "Pacote 10 · 60 dias"},
  {sessions: 20, validDays: 90, label: "Pacote 20 · 90 dias"}
];
function finPackagePreset(sessions, startISO) {
  const preset = FIN_PACKAGE_PRESETS.find(
    (p) => p.sessions === Number(sessions));
  if (!preset) return null;
  const start = String(startISO || "").slice(0, 10);
  const base = new Date(`${start}T00:00:00Z`);
  if (!start || Number.isNaN(base.getTime())) return null;
  const until = new Date(base.getTime() +
    preset.validDays * 24 * 60 * 60 * 1000);
  return {sessions_total: preset.sessions, valid_days: preset.validDays,
    starts_on: start, valid_until: until.toISOString().slice(0, 10),
    description: `Pacote ${preset.sessions} aulas`};
}
/* Quem compra pacote de aulas NÃO tem mensalidade (regra do Tiago,
   2026-12-26). Alunos de pacote conhecidos: Guilherme Boeira (9) e
   Marisete Peruchin (17). A modalidade de cobrança é editável na ficha
   (Cadastro) e persiste em student_files.profile.billing_mode
   ("pacote" | "mensalidade") — sem migração; o sync da ficha preserva
   essa chave. Sem marcação na ficha, vale esta lista padrão. */
const FIN_PACKAGE_STUDENT_IDS = [9, 17];
function finBillingMode(file) {
  const marked = file?.profile?.billing_mode;
  if (marked === "pacote" || marked === "mensalidade") return marked;
  return FIN_PACKAGE_STUDENT_IDS.includes(Number(file?.gest_id))
    ? "pacote" : "mensalidade";
}
function finIsPackageStudent(file) {
  return finBillingMode(file) === "pacote";
}
function finPackageStudents(files) {
  return (files || []).filter((f) => f.active && finIsPackageStudent(f));
}
function finMonthOf(date = new Date()) {
  const m = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  return m < FIN_FIRST_MONTH ? FIN_FIRST_MONTH : m;
}
function finShiftMonth(month, delta) {
  const [y, m] = String(month).split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  const out = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  return out < FIN_FIRST_MONTH ? FIN_FIRST_MONTH : out;
}
/* Pacote entra como entrada do aluno no mês da VENDA (starts_on),
   não no mês navegado no financeiro nem no vencimento (regra do
   Tiago, 2026-12-26). Dois pacotes do mesmo aluno no mesmo mês
   somam nas entradas do mês — a agregação por mês já soma. */
function finSaleMonth(startsOn, fallbackMonth) {
  const day = String(startsOn || "").slice(0, 10);
  const month = /^\d{4}-\d{2}-\d{2}$/.test(day)
    ? day.slice(0, 7) : (fallbackMonth || finMonthOf());
  return month < FIN_FIRST_MONTH ? FIN_FIRST_MONTH : month;
}
function finChargeMonth(c) {
  if (c?.kind === "pacote" && c.starts_on) {
    return finSaleMonth(c.starts_on, String(c.competence || "").slice(0, 7));
  }
  return String(c?.competence || "").slice(0, 7);
}
function finMonthLabel(month) {
  const names = ["janeiro","fevereiro","março","abril","maio","junho","julho",
    "agosto","setembro","outubro","novembro","dezembro"];
  const [y, m] = String(month).split("-").map(Number);
  return `${names[m - 1]} de ${y}`;
}
function finChargePaidAmount(c) {
  const amount = Number(c?.amount) || 0;
  const paid = Number(c?.paid_amount);
  if (Number.isFinite(paid)) return Math.min(Math.max(paid, 0), amount);
  return c?.paid ? amount : 0;
}
function finChargeStatus(c) {
  const amount = Number(c?.amount) || 0;
  const paid = finChargePaidAmount(c);
  if (amount > 0 && paid >= amount) return "pago";
  if (paid > 0) return "parcial";
  return "aberto";
}
function finTotals(charges) {
  const list = Array.isArray(charges) ? charges : [];
  const total = list.reduce((a, c) => a + (Number(c.amount) || 0), 0);
  const recebido = list.reduce((a, c) => a + finChargePaidAmount(c), 0);
  return {count: list.length, total, recebido, aberto: total - recebido,
    pagas: list.filter((c) => finChargeStatus(c) === "pago").length};
}
/* Relatório de entradas (pedido do Tiago, 2026-12-26): trimestral,
   semestral ou anual, com gráficos. Entrada = recebido (paid_amount)
   pelo mês de competência; a receber (amount) e em aberto acompanham.
   Agregação pura, sem DOM, para testar sem navegador. */
const FIN_REPORT_PERIODS = [
  {id: "trimestral", label: "Trimestral", months: 3, parts: 4},
  {id: "semestral", label: "Semestral", months: 6, parts: 2},
  {id: "anual", label: "Anual", months: 12, parts: 1}
];
const FIN_MONTH_SHORT = ["jan", "fev", "mar", "abr", "mai", "jun",
  "jul", "ago", "set", "out", "nov", "dez"];
function finMoneyBR(v) {
  const n = Number(v) || 0;
  return n.toLocaleString("pt-BR",
    {style: "currency", currency: "BRL"});
}
function finReportPeriod(id) {
  return FIN_REPORT_PERIODS.find((p) => p.id === id) ||
    FIN_REPORT_PERIODS[2];
}
/* Parte do ano em que cai um mês "AAAA-MM": trimestre 1–4, semestre
   1–2, anual sempre 1. */
function finReportPartFor(periodId, month) {
  const period = finReportPeriod(periodId);
  const m = Number(String(month).slice(5, 7)) || 1;
  return Math.min(period.parts,
    Math.floor((m - 1) / period.months) + 1);
}
function finReportMonths(periodId, year, part) {
  const period = finReportPeriod(periodId);
  const y = Math.max(2027, Number(year) || 2027);
  const p = Math.min(period.parts, Math.max(1, Number(part) || 1));
  const first = (p - 1) * period.months + 1;
  return Array.from({length: period.months}, (_, i) =>
    `${y}-${String(first + i).padStart(2, "0")}`);
}
function finReportLabel(periodId, year, part) {
  const period = finReportPeriod(periodId);
  const y = Math.max(2027, Number(year) || 2027);
  if (period.id === "anual") return `Ano de ${y}`;
  const p = Math.min(period.parts, Math.max(1, Number(part) || 1));
  return period.id === "trimestral"
    ? `${p}º trimestre de ${y}` : `${p}º semestre de ${y}`;
}
function finReportKind(kind) {
  return kind === "mensalidade" || kind === "pacote" ? kind : "avulsa";
}
function finReportData(charges, periodId, year, part) {
  const months = finReportMonths(periodId, year, part).map((month) => ({
    month,
    label: FIN_MONTH_SHORT[Number(month.slice(5, 7)) - 1],
    total: 0, recebido: 0, aberto: 0, count: 0,
    byKind: {mensalidade: 0, pacote: 0, avulsa: 0},
    byKindTotal: {mensalidade: 0, pacote: 0, avulsa: 0}
  }));
  const byMonth = new Map(months.map((m) => [m.month, m]));
  for (const c of Array.isArray(charges) ? charges : []) {
    const slot = byMonth.get(finChargeMonth(c));
    if (!slot) continue;
    const amount = Number(c.amount) || 0;
    const paid = finChargePaidAmount(c);
    const kind = finReportKind(c.kind);
    slot.total += amount;
    slot.recebido += paid;
    slot.count += 1;
    slot.byKind[kind] += paid;
    slot.byKindTotal[kind] += amount;
  }
  let acumulado = 0;
  for (const m of months) {
    m.aberto = m.total - m.recebido;
    acumulado += m.recebido;
    m.acumulado = acumulado;
  }
  const total = months.reduce((a, m) => a + m.total, 0);
  const recebido = months.reduce((a, m) => a + m.recebido, 0);
  const byKind = {mensalidade: 0, pacote: 0, avulsa: 0};
  const byKindTotal = {mensalidade: 0, pacote: 0, avulsa: 0};
  for (const m of months) {
    for (const kind of Object.keys(byKind)) {
      byKind[kind] += m.byKind[kind];
      byKindTotal[kind] += m.byKindTotal[kind];
    }
  }
  const best = months.reduce((acc, m) =>
    m.recebido > (acc?.recebido ?? 0) ? m : acc, null);
  return {
    period: finReportPeriod(periodId).id,
    label: finReportLabel(periodId, year, part),
    months, total, recebido, aberto: total - recebido,
    count: months.reduce((a, m) => a + m.count, 0),
    pctRecebido: total > 0 ? (recebido / total) * 100 : 0,
    mediaMensal: months.length ? recebido / months.length : 0,
    melhorMes: best && best.recebido > 0 ? best : null,
    byKind, byKindTotal
  };
}
function finReportSummaryText(data) {
  const lines = [
    `Relatório de entradas — ${data.label}`,
    `Recebido: ${finMoneyBR(data.recebido)} de ${finMoneyBR(data.total)} ` +
      `(${data.pctRecebido.toFixed(1).replace(".", ",")}%) · ` +
      `em aberto ${finMoneyBR(data.aberto)}`,
    `Média mensal recebida: ${finMoneyBR(data.mediaMensal)}` +
      (data.melhorMes
        ? ` · melhor mês: ${finMonthLabel(data.melhorMes.month)} ` +
          `(${finMoneyBR(data.melhorMes.recebido)})` : ""),
    "",
    ...data.months.map((m) =>
      `${finMonthLabel(m.month)}: recebido ${finMoneyBR(m.recebido)} · ` +
      `a receber ${finMoneyBR(m.total)} · em aberto ${finMoneyBR(m.aberto)}`),
    "",
    `Por tipo (recebido): mensalidades ${finMoneyBR(data.byKind.mensalidade)} · ` +
      `pacotes ${finMoneyBR(data.byKind.pacote)} · ` +
      `avulsas ${finMoneyBR(data.byKind.avulsa)}`
  ];
  return lines.join("\n");
}
function finSortCharges(charges) {
  return [...(Array.isArray(charges) ? charges : [])].sort((a, b) =>
    (a.due_day ?? 99) - (b.due_day ?? 99) ||
    adminNormText(a.student_name).localeCompare(adminNormText(b.student_name), "pt-BR") ||
    String(a.kind).localeCompare(String(b.kind)));
}
/* Cobranças de mensalidade que faltam gerar no mês, a partir das fichas
   ativas com mensalidade preenchida. Sem mensalidade = sem cobrança
   (nunca inventar); quem falta aparece como pendência na tela. */
function finMissingMonthly(files, charges, month) {
  const have = new Set((charges || [])
    .filter((c) => c.kind === "mensalidade" &&
      String(c.competence).slice(0, 7) === month)
    .map((c) => String(c.student_gest_id)));
  return (files || []).filter((f) => f.active && !finIsPackageStudent(f) &&
    f.monthly_fee !== null && f.monthly_fee !== undefined &&
    Number(f.monthly_fee) > 0 && !have.has(String(f.gest_id)));
}
function finNoFeeStudents(files) {
  /* Aluno de pacote não é pendência de mensalidade: ele não tem
     mensalidade por regra, mesmo com valor preenchido no cadastro. */
  return (files || []).filter((f) => f.active && !finIsPackageStudent(f) &&
    (f.monthly_fee === null || f.monthly_fee === undefined));
}
function finPackageBalance(c) {
  if (!c || c.kind !== "pacote" || c.sessions_total === null ||
      c.sessions_total === undefined) return null;
  return Math.max(0, Number(c.sessions_total) - (Number(c.sessions_used) || 0));
}
/* Baixa do pacote: aula_dada e falta_sem_aviso descontam 1;
   falta_com_aviso só registra no histórico, sem descontar. */
function finApplySession(c, type, dateISO, note = "") {
  const log = Array.isArray(c.session_log) ? [...c.session_log] : [];
  const used = Number(c.sessions_used) || 0;
  const discounts = type === "aula_dada" || type === "falta_sem_aviso";
  if (discounts && finPackageBalance(c) <= 0) {
    throw new Error("Pacote sem saldo: renove ou ajuste o total de aulas.");
  }
  log.push({date: dateISO, type, note: String(note || "")});
  return {sessions_used: discounts ? used + 1 : used, session_log: log};
}
function finUndoSession(c) {
  const log = Array.isArray(c.session_log) ? [...c.session_log] : [];
  const last = log.pop();
  if (!last) throw new Error("Nenhuma aula registrada para desfazer.");
  const discounts = last.type === "aula_dada" || last.type === "falta_sem_aviso";
  return {sessions_used: Math.max(0,
    (Number(c.sessions_used) || 0) - (discounts ? 1 : 0)), session_log: log};
}
function validateChargeDraft(d) {
  const errors = [];
  const amount = parseDecimalBR(d.amount);
  if (amount === null || Number.isNaN(amount) || amount < 0) {
    errors.push("Valor inválido — use vírgula decimal (ex.: 390,00).");
  }
  const paidAmount = d.paid_amount === "" || d.paid_amount === null ||
    d.paid_amount === undefined ? 0 : parseDecimalBR(d.paid_amount);
  if (Number.isNaN(paidAmount) || paidAmount < 0 ||
      (amount !== null && !Number.isNaN(amount) && paidAmount > amount)) {
    errors.push("Valor pago deve ficar entre 0 e o valor da cobrança.");
  }
  const due = String(d.due_day ?? "").trim();
  const dueDay = due === "" ? null : Number(due);
  if (dueDay !== null && (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31)) {
    errors.push("Dia de vencimento entre 1 e 31, ou vazio.");
  }
  let sessionsTotal = null;
  if (d.kind === "pacote") {
    sessionsTotal = Number(d.sessions_total);
    if (!Number.isInteger(sessionsTotal) || sessionsTotal <= 0) {
      errors.push("Pacote: informe o total de aulas (ex.: 10).");
      sessionsTotal = null;
    }
  }
  return {errors, patch: {
    amount: Number.isNaN(amount) ? null : amount,
    paid_amount: Number.isNaN(paidAmount) ? 0 : paidAmount,
    paid: amount !== null && amount > 0 && paidAmount >= amount,
    due_day: dueDay,
    description: String(d.description || "").trim() || null,
    payment_method: String(d.payment_method || "").trim() || null,
    paid_on: String(d.paid_on || "").trim() || null,
    notes: String(d.notes || "").trim() || null,
    sessions_total: sessionsTotal,
    starts_on: String(d.starts_on || "").trim() || null,
    valid_until: String(d.valid_until || "").trim() || null
  }};
}

/* Exportar alterações: formato consumido pela sincronização de volta ao
   GEST_TE (frente C), documentado em sync/EXPORTAR-ALTERACOES.md. */
function exportSinceISO(range, customDate, now = new Date()) {
  if (range === "tudo") return null;
  if (range === "data") {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(customDate || ""));
    if (!m) throw new Error("Escolha a data inicial da exportação.");
    const dt = new Date(`${customDate}T00:00:00`);
    if (Number.isNaN(dt.getTime())) throw new Error("Data inicial inválida.");
    return dt.toISOString();
  }
  const days = range === "90" ? 90 : 30;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}
function filterChangedSince(rows, sinceISO) {
  const list = Array.isArray(rows) ? rows : [];
  if (!sinceISO) return [...list];
  const since = Date.parse(sinceISO);
  return list.filter((r) => {
    const t = Date.parse(r?.updated_at || "");
    return Number.isFinite(t) && t >= since;
  });
}
function buildExportPayload(studentFiles, assessmentReports, exportedAt,
    monthlyCharges) {
  return {
    exported_at: exportedAt || new Date().toISOString(),
    student_files: Array.isArray(studentFiles) ? studentFiles : [],
    assessment_reports: Array.isArray(assessmentReports) ? assessmentReports : [],
    monthly_charges: Array.isArray(monthlyCharges) ? monthlyCharges : []
  };
}
/* Relatório criado no painel (ainda não existe no GEST_TE): gest_id
   negativo, fora da faixa dos ids do GEST, para a frente C reconhecer
   que nasceu no app e mapear na volta. */
function newPanelReportGestId(now = Date.now()) {
  return -Math.abs(Math.floor(now));
}

/* Escrita/leitura no Supabase (cliente injetado: testável com mock).
   updated_at é gravado aqui também, para a exportação por data funcionar
   mesmo se a tabela não tiver trigger de updated_at. */
async function adminUpdateRow(client, table, matchColumn, matchValue, patch) {
  const {data, error} = await client.from(table)
    .update({...patch, updated_at: new Date().toISOString()})
    .eq(matchColumn, matchValue).select().single();
  if (error) throw new Error(error.message || `Erro ao salvar em ${table}.`);
  return data;
}
const saveStudentFileRow = (client, gestId, patch) =>
  adminUpdateRow(client, "student_files", "gest_id", gestId, patch);
const saveReportRow = (client, id, patch) =>
  adminUpdateRow(client, "assessment_reports", "id", id, patch);
const saveAssessmentShared = (client, id, shared) =>
  adminUpdateRow(client, "assessments", "id", id, {shared: Boolean(shared)});
const savePhotoShared = (client, id, shared) =>
  adminUpdateRow(client, "assessment_photos", "id", id,
    {shared_with_student: Boolean(shared)});
async function createReportRow(client, row) {
  const {data, error} = await client.from("assessment_reports")
    .insert(row).select().single();
  if (error) throw new Error(error.message || "Erro ao criar o relatório.");
  return data;
}
async function fetchExportData(client, sinceISO) {
  const fetchTable = async (table) => {
    let query = client.from(table).select("*");
    if (sinceISO) query = query.gte("updated_at", sinceISO);
    const {data, error} = await query.order("updated_at", {ascending: true});
    if (error) throw new Error(error.message || `Erro ao ler ${table}.`);
    return data || [];
  };
  const [studentFiles, assessmentReports, monthlyCharges] = await Promise.all([
    fetchTable("student_files"), fetchTable("assessment_reports"),
    fetchTable("monthly_charges").catch(() => [])
  ]);
  return buildExportPayload(studentFiles, assessmentReports, undefined,
    monthlyCharges);
}

/* Formulário cadastro+anamnese (2026-12-30, decisões do Tiago): código
   por pessoa de uso único, fotos no formulário, código do app automático
   ao aprovar, não aprovado apaga em 90 dias. Funções puras: payload v1
   (assessoria/formulario/CONTRATO.md) -> ficha (cadastro/profile/
   anamnesis no formato do painel) e de→para do vínculo (só vazios
   marcados por padrão; divergência ele decide item a item; financeiro
   nunca vem do formulário). */
const FORM_PHOTO_KINDS = ["frente", "costas", "direita", "esquerda"];
function formText(v) { return String(v ?? "").trim(); }
function formBool(v) { return v === true ? true : v === false ? false : null; }
function formNum(v) {
  const n = parseDecimalBR(v);
  return n === null || Number.isNaN(n) ? null : n;
}
function formPayloadToFicha(payload) {
  const p = (payload && typeof payload === "object") ? payload : {};
  const c = p.cadastro || {}, r = p.rotina || {}, a = p.anamnese || {};
  const weekly = Number.isInteger(Number(c.weekly_frequency)) &&
    Number(c.weekly_frequency) >= 1 && Number(c.weekly_frequency) <= 7
    ? Number(c.weekly_frequency) : null;
  const obsParts = [
    ["Profissão", a.profession], ["Dores atuais", a.pain],
    ["Intensidade da dor (0-10)", a.pain_intensity],
    ["Acompanhamento médico", a.medical_followup],
    ["Liberação médica", a.clearance === true ? "sim"
      : a.clearance === false ? "não" : a.clearance],
    ["Outras patologias", a.other_pathologies],
    ["Sono", [a.sleep_hours ? `${a.sleep_hours}h` : "", a.sleep_quality]
      .filter(Boolean).join(" · ")],
    ["Alimentação", a.food],
    ["Objetivo (detalhe)", c.objective_detail],
    ["Observações do aluno", a.observations]
  ].filter(([, v]) => formText(v) !== "")
    .map(([k, v]) => `${k}: ${formText(v)}`);
  const draft = {
    data: {
      ...adminClone(ADMIN_EMPTY_ANAM_DATA),
      weeklyFrequency: weekly,
      lastMedicalVisit: formText(a.last_medical_visit),
      surgery: formBool(a.surgery), surgeryDetail: formText(a.surgery_detail),
      fracture: formBool(a.fracture), fractureDetail: formText(a.fracture_detail),
      diabetesType1: formBool(a.diabetes?.type1),
      cardiovascularDisease: formBool(a.cardiovascular),
      cardiovascularDetail: formText(a.cardiovascular_detail),
      weightKg: formNum(a.weight_kg), heightCm: formNum(a.height_cm),
      healthPlan: formText(a.health_plan),
      hypertension: {has: formBool(a.hypertension?.has), medication: ""},
      diabetes: {has: formBool(a.diabetes?.has), medication: ""},
      cholesterol: {has: formBool(a.cholesterol?.has), medication: ""},
      psychiatric: {has: formBool(a.psychiatric?.has),
        detail: formText(a.psychiatric?.detail),
        subtypes: Array.isArray(a.psychiatric?.subtypes)
          ? a.psychiatric.subtypes.map(formText).filter(Boolean) : [],
        medication: ""},
      activityLevel: formText(a.activity_level),
      smoker: formBool(a.smoker),
      cigarettesPerDay: formNum(a.cigarettes_per_day),
      stressed: formBool(a.stressed), alcohol: formBool(a.alcohol),
      alcoholFrequency: formText(a.alcohol_frequency),
      alcoholQuantity: formText(a.alcohol_quantity), otherInfo: ""
    },
    parq: Array.from({length: 7}, (_, i) =>
      Array.isArray(p.parq) ? formBool(p.parq[i]) : null),
    parqDate: formText(p.parq_date),
    medication: formText(a.medication),
    examsClearance: [formText(a.exams),
      a.clearance === true ? "liberação médica: sim"
        : a.clearance === false ? "liberação médica: não"
        : formText(a.clearance)].filter(Boolean).join(" · "),
    adherence: "",
    observations: obsParts.join("\n")
  };
  return {
    cadastro: {
      name: formText(c.name),
      modality: ({assessoria_online: "Assessoria online",
        presencial: "Presencial"})[formText(c.modality)] ||
        formText(c.modality) || null,
      birth_date: formText(c.birth_date) || null,
      whatsapp: formText(c.whatsapp) || null,
      email: formText(c.email) || null,
      objective: formText(c.objective) || null,
      weekly_frequency: weekly, active: true
    },
    profile: {
      nickname: formText(c.nickname), sex: formText(c.sex),
      city: formText(c.city), uf: formText(c.uf),
      objective_detail: formText(c.objective_detail),
      session_minutes: formNum(c.session_minutes),
      rotina: {
        where: formText(r.where),
        equipment: Array.isArray(r.equipment)
          ? r.equipment.map(formText).filter(Boolean) : [],
        experience: formText(r.experience),
        training_time: formText(r.training_time),
        had_trainer: formBool(r.had_trainer),
        available: formText(r.available),
        work_type: formText(r.work_type),
        other_activities: formText(r.other_activities)
      },
      consents: {
        lgpd: p.consents?.lgpd === true, truth: p.consents?.truth === true,
        photo_marketing: p.consents?.photo_marketing === true
      },
      origin: "formulario"
    },
    anamnesis: buildAnamnesisJson({}, draft),
    draft
  };
}
function formSetPath(obj, path, value) {
  const parts = String(path).split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}
function formIsEmpty(v) {
  return v === null || v === undefined ||
    (typeof v === "string" && v.trim() === "") ||
    (Array.isArray(v) && v.length === 0);
}
function formShow(v) {
  if (formIsEmpty(v)) return "não registrado — confirmar";
  if (v === true) return "Sim";
  if (v === false) return "Não";
  if (Array.isArray(v)) return v.join(", ");
  return String(v);
}
/* De→para do vínculo: uma linha por campo diferente; marcado por padrão
   só quando o atual está vazio. Nada sobrescreve sem ele marcar. */
function formDePara(payload, file) {
  const ficha = formPayloadToFicha(payload);
  const rows = [];
  const add = (key, label, from, to) => {
    if (formIsEmpty(to)) return;
    if (JSON.stringify(from ?? null) === JSON.stringify(to ?? null)) return;
    rows.push({key, label, from, to, empty: formIsEmpty(from),
      checked: formIsEmpty(from)});
  };
  const cadLabels = {name: "Nome", modality: "Modalidade",
    birth_date: "Nascimento", whatsapp: "WhatsApp", email: "E-mail",
    objective: "Objetivo", weekly_frequency: "Frequência semanal"};
  Object.entries(cadLabels).forEach(([k, label]) =>
    add(`cadastro.${k}`, label, file?.[k] ?? null, ficha.cadastro[k]));
  add("profile.nickname", "Apelido", file?.profile?.nickname, ficha.profile.nickname);
  add("profile.sex", "Sexo", file?.profile?.sex, ficha.profile.sex);
  const cur = normalizeAnamnesisDraft(file?.anamnesis || {});
  const dataLabels = {weightKg: "Peso (kg)", heightCm: "Altura (cm)",
    lastMedicalVisit: "Última visita médica", surgery: "Cirurgia",
    surgeryDetail: "Cirurgia (detalhe)", fracture: "Fratura",
    fractureDetail: "Fratura (detalhe)",
    cardiovascularDisease: "Doença cardiovascular",
    cardiovascularDetail: "Cardiovascular (detalhe)",
    healthPlan: "Plano de saúde", activityLevel: "Nível de atividade",
    smoker: "Fumante", cigarettesPerDay: "Cigarros/dia",
    stressed: "Estresse", alcohol: "Álcool",
    alcoholFrequency: "Álcool (frequência)",
    alcoholQuantity: "Álcool (quantidade)"};
  Object.entries(dataLabels).forEach(([k, label]) =>
    add(`anam.data.${k}`, label, cur.data[k], ficha.draft.data[k]));
  [["hypertension", "Hipertensão"], ["diabetes", "Diabetes"],
   ["cholesterol", "Colesterol"], ["psychiatric", "Psiquiátrico"]]
    .forEach(([k, label]) => add(`anam.data.${k}.has`, label,
      cur.data[k]?.has, ficha.draft.data[k]?.has));
  add("anam.medication", "Medicação", cur.medication, ficha.draft.medication);
  add("anam.examsClearance", "Exames/liberação", cur.examsClearance,
    ficha.draft.examsClearance);
  add("anam.observations", "Observações", cur.observations,
    ficha.draft.observations);
  ficha.draft.parq.forEach((v, i) =>
    add(`anam.parq.${i}`, `PAR-Q pergunta ${i + 1}`, cur.parq[i], v));
  return {ficha, rows};
}
/* Aplica só as linhas marcadas sobre a ficha existente. */
function formApplyChoices(payload, file, checkedKeys) {
  const {ficha, rows} = formDePara(payload, file);
  const checked = new Set(checkedKeys || []);
  const cadastroPatch = {};
  const profile = {...(file?.profile || {})};
  const draft = normalizeAnamnesisDraft(file?.anamnesis || {});
  rows.filter((r) => checked.has(r.key)).forEach((r) => {
    const [scope, ...rest] = r.key.split(".");
    if (scope === "cadastro") cadastroPatch[rest[0]] = r.to;
    else if (scope === "profile") profile[rest[0]] = r.to;
    else if (rest[0] === "data") formSetPath(draft.data, rest.slice(1).join("."), r.to);
    else if (rest[0] === "parq") {
      draft.parq[Number(rest[1])] = r.to;
      if (ficha.draft.parqDate) draft.parqDate = ficha.draft.parqDate;
    } else draft[rest[0]] = r.to;
  });
  /* Rotina/consentimentos do formulário entram no profile (não apagam o
     que já existe fora dessas chaves). */
  profile.rotina = ficha.profile.rotina;
  profile.consents = ficha.profile.consents;
  profile.city = profile.city || ficha.profile.city;
  profile.uf = profile.uf || ficha.profile.uf;
  if (cadastroPatch.weekly_frequency !== undefined) {
    draft.data.weeklyFrequency = cadastroPatch.weekly_frequency;
  }
  return {cadastroPatch, profile,
    anamnesis: buildAnamnesisJson(file?.anamnesis || {}, draft)};
}
function formPendingSubmissions(submissions) {
  return (Array.isArray(submissions) ? submissions : [])
    .filter((s) => s.status === "pending")
    .sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)));
}
function formDuplicatePending(submissions, submission) {
  const zap = formText(submission?.payload?.cadastro?.whatsapp).replace(/\D/g, "");
  if (!zap) return null;
  return formPendingSubmissions(submissions).find((s) =>
    s.id !== submission.id &&
    formText(s.payload?.cadastro?.whatsapp).replace(/\D/g, "") === zap) || null;
}
const FORM_PUBLIC_LINK =
  "https://tiagoluizecher-hue.github.io/assessoria-te-online/formulario/";
function formInviteLink(code) {
  return "https://tiagoluizecher-hue.github.io/assessoria-te-online/formulario/?codigo=" +
    encodeURIComponent(code || "");
}

/* ADMIN-FILE-END */

/* ---------- Ficha do aluno no painel (Fase 1) ----------
   Lista (busca/filtro/ordenação) -> ficha com abas Cadastro | Anamnese |
   Avaliações | Treino. Tudo acionável ao toque no celular: interruptores
   (ativo, aprovado, compartilhar), sim/não de um toque, seleção das
   avaliações do relatório, gráfico por métrica, sessões expansíveis e
   salvamento com retorno imediato (salvo/erro). */
function adminEntries() {
  return mergeStudentEntries(state.adminData?.students || [],
    state.adminData?.studentFiles || []);
}
function selectedAdminEntry(entries) {
  return entries.find((e) => e.key === state.selectedEntryKey) ||
    entries.find((e) => e.active) || entries[0] || null;
}
function ensureAdminDrafts(entry) {
  if (!entry || state.draftKey === entry.key) return;
  state.draftKey = entry.key;
  state.cadastroDirty = false;
  state.anamDirty = false;
  state.anamSection = "dados";
  const f = entry.file;
  state.cadastroDraft = {
    name: f?.name || entry.name || "",
    modality: f?.modality || "",
    birth_date: String(f?.birth_date || "").slice(0, 10),
    whatsapp: f?.whatsapp || "",
    email: f?.email || "",
    objective: f?.objective || "",
    weekly_frequency: f?.weekly_frequency ?? "",
    monthly_fee: f?.monthly_fee === null || f?.monthly_fee === undefined
      ? "" : fmtMoneyBR(f.monthly_fee),
    due_day: f?.due_day ?? "",
    billing_mode: finBillingMode(f),
    active: entry.active
  };
  state.anamDraft = normalizeAnamnesisDraft(f?.anamnesis || {});
  /* Frequência mora no Cadastro; o espelho da anamnese acompanha. */
  if (f?.weekly_frequency !== null && f?.weekly_frequency !== undefined) {
    state.anamDraft.data.weeklyFrequency = f.weekly_frequency;
  }
}
function entryRows(entry, rows) {
  return (Array.isArray(rows) ? rows : []).filter((r) =>
    (entry.studentId && String(r.student_id) === String(entry.studentId)) ||
    (entry.gestId !== null && entry.gestId !== undefined &&
     String(r.student_gest_id) === String(entry.gestId)));
}
function switchHtml(action, on, label, extraAttrs = "") {
  return `<button type="button" class="switch ${on ? "on" : ""}" role="switch"
    aria-checked="${on}" aria-label="${esc(label)}" data-action="${action}" ${extraAttrs}>
    <span class="switch-track"><span class="switch-thumb"></span></span>
    <span class="switch-label">${esc(label)}: <strong>${on ? "Sim" : "Não"}</strong></span>
  </button>`;
}
function fileNoticeHtml() {
  if (!state.fileNotice) return "";
  return `<p class="file-notice ${state.fileNotice.kind === "error" ? "error" : "ok"}"
    role="${state.fileNotice.kind === "error" ? "alert" : "status"}">${esc(state.fileNotice.text)}</p>`;
}
function setDraftPath(obj, path, value) {
  const parts = String(path).split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}
function getDraftPath(obj, path) {
  return String(path).split(".").reduce((cur, p) => cur?.[p], obj);
}

function renderStudentListItems(entries) {
  const visible = filterStudentEntries(entries, state.adminSearch, state.adminFilter);
  if (!visible.length) {
    return `<p class="muted">Nenhum aluno ${state.adminFilter === "ativos" ? "ativo" :
      state.adminFilter === "inativos" ? "inativo" : ""}${state.adminSearch ? ` com “${esc(state.adminSearch)}” no nome` : ""}.</p>`;
  }
  return visible.map((e) => {
    const f = e.file;
    const parqYes = f ? normalizeAnamnesisDraft(f.anamnesis || {})
      .parq.filter((a) => a === true).length : 0;
    const meta = [
      f?.modality || "",
      f?.monthly_fee !== null && f?.monthly_fee !== undefined
        ? `R$ ${fmtMoneyBR(f.monthly_fee)}${f.due_day ? ` · vence dia ${f.due_day}` : ""}` : "",
      f?.weekly_frequency ? `${f.weekly_frequency}x/semana` : ""
    ].filter(Boolean).join(" · ");
    const gam = gamificationForEntry(e);
    const mon = monitoringForEntry(e);
    return `<button type="button" class="list-item ${state.selectedEntryKey === e.key ? "active" : ""}"
      data-action="select-student" data-key="${esc(e.key)}"
      aria-label="Abrir ficha de ${esc(e.name)}">
      <strong>${esc(e.name)}</strong>
      <span class="list-item-badges">
        <span class="badge ${e.active ? "green" : ""}">${e.active ? "Ativo" : "Inativo"}</span>
        ${parqYes ? `<span class="badge red">PAR-Q ⚠ ${parqYes} SIM</span>` : ""}
        ${!e.file ? `<span class="badge amber">sem ficha do GEST_TE</span>` : ""}
        ${e.file && !e.hasPortal ? `<span class="badge amber">sem acesso ao app</span>` : ""}
        ${mon?.attention ? `<span class="badge amber" title="${esc(mon.attentionReason)}">⚠ atenção</span>` : ""}
        ${mon?.latestRecoveryIndex !== null && mon?.latestRecoveryIndex !== undefined ? `<span class="badge" title="Recuperação do check-in mais recente">recup. ${String(mon.latestRecoveryIndex).replace(".", ",")}/10</span>` : ""}
        ${gam && gam.totalWorkouts ? `<span class="badge" title="${gam.xp} pontos · ${gam.totalWorkouts} treinos · melhor sequência ${gam.bestStreak} semanas">Nv ${gam.level} ${esc(gam.title)}${gam.streak ? ` · 🔥 ${gam.streak} sem de sequência` : ""}</span>` : ""}
      </span>
      ${meta ? `<span class="list-item-meta">${esc(meta)}</span>` : ""}
    </button>`;
  }).join("");
}

function renderCadastroTab(entry) {
  const d = state.cadastroDraft;
  const hasFile = Boolean(entry.file);
  const dis = hasFile ? "" : "disabled";
  const emptyHint = (v) => String(v ?? "").trim() === ""
    ? `<span class="field-hint">não registrado — confirmar</span>` : "";
  const field = (key, label, attrs = "", hint = true) => `
    <div><label for="cad-${key}">${label}</label>
    <input id="cad-${key}" data-cadastro-field="${key}" value="${esc(d[key] ?? "")}" ${attrs}>
    ${hint ? emptyHint(d[key]) : ""}</div>`;
  const profile = entry.file?.profile && typeof entry.file.profile === "object"
    ? entry.file.profile : {};
  const profileLabels = [
    ["nickname", "Apelido"], ["sex", "Sexo"], ["plan", "Plano"],
    ["startDate", "Início"], ["paymentMethod", "Pagamento"],
    ["packageTotal", "Pacote (total)"], ["packageDone", "Pacote (feitas)"],
    ["packageAbsences", "Pacote (faltas)"], ["packageMakeups", "Pacote (reposições)"],
    ["notes", "Observações do cadastro"]
  ];
  const profileItems = profileLabels
    .filter(([k]) => profile[k] !== null && profile[k] !== undefined &&
      String(profile[k]).trim() !== "" &&
      !(k.startsWith("package") && Number(profile[k]) === 0))
    .filter(([k], i, arr) => arr.findIndex(([, l]) => l ===
      profileLabels.find(([kk]) => kk === k)[1]) === i);
  return `
  ${hasFile ? "" : `<div class="file-alert" role="note">
    Este aluno ainda não tem ficha sincronizada do GEST_TE (student_files).
    Nome e ativo já dá para editar aqui; os demais campos liberam quando a
    sincronização criar a ficha dele.</div>`}
  <div class="grid two">
    ${field("name", "Nome", "", false)}
    ${field("modality", "Modalidade", `${dis} placeholder="Ex.: Personal, Assessoria"`)}
    ${field("birth_date", "Data de nascimento", `${dis} type="date"`)}
    ${field("whatsapp", "WhatsApp", `${dis} inputmode="tel" autocomplete="tel" placeholder="Ex.: 54999990000"`)}
    ${field("email", "E-mail", `${dis} type="email" autocomplete="email"`)}
    ${field("objective", "Objetivo", `${dis} placeholder="Ex.: Emagrecimento, força…"`)}
    <div><label for="cad-weekly_frequency">Frequência semanal (vezes)</label>
      <select id="cad-weekly_frequency" data-cadastro-field="weekly_frequency" ${dis}>
        <option value="">Não registrado</option>
        ${[1,2,3,4,5,6,7].map((n) => `<option value="${n}" ${String(d.weekly_frequency) === String(n) ? "selected" : ""}>${n}x por semana</option>`).join("")}
      </select>${emptyHint(d.weekly_frequency)}</div>
    <div><label for="cad-billing_mode">Cobrança</label>
      <select id="cad-billing_mode" data-cadastro-field="billing_mode" ${dis}>
        <option value="mensalidade" ${d.billing_mode !== "pacote" ? "selected" : ""}>Mensalidade</option>
        <option value="pacote" ${d.billing_mode === "pacote" ? "selected" : ""}>Pacote de aulas (sem mensalidade)</option>
      </select>
      ${d.billing_mode === "pacote" ? `<span class="field-hint">Aluno de pacote — sem mensalidade; o financeiro não gera cobrança mensal.</span>` : ""}</div>
    ${field("monthly_fee", "Mensalidade (R$)", `${dis} inputmode="decimal" placeholder="Ex.: 390,00"`)}
    ${field("due_day", "Dia de vencimento", `${dis} inputmode="numeric" placeholder="1 a 31"`)}
  </div>
  <div class="switch-row">
    ${switchHtml("toggle-cadastro-active", Boolean(d.active), "Aluno ativo")}
    <span class="small muted">Inativo não entra no app com o código de acesso.</span>
  </div>
  ${profileItems.length ? `<div class="profile-readonly">
    <h3>Do GEST_TE (somente leitura nesta fase)</h3>
    <dl class="assess-kv">${profileItems.map(([k, label]) =>
      `<div><dt>${esc(label)}</dt><dd>${esc(profile[k])}</dd></div>`).join("")}</dl>
    <p class="small muted">Apelido, sexo, plano, início, pagamento, pacote e
    observações continuam sendo editados no GEST_TE por enquanto; eles chegam
    aqui na sincronização (profile).</p>
  </div>` : ""}
  <div class="save-row">
    <button type="button" class="btn red" data-action="save-cadastro">
      Salvar cadastro${state.cadastroDirty ? " •" : ""}</button>
    ${state.cadastroDirty ? `<span class="small muted">Alterações não salvas</span>` : ""}
  </div>`;
}

function renderAnamneseTab(entry) {
  if (!entry.file) {
    return `<div class="file-alert" role="note">A anamnese aparece aqui quando a
      ficha deste aluno for sincronizada do GEST_TE (student_files).</div>`;
  }
  const draft = state.anamDraft;
  const data = draft.data;
  const progress = anamnesisProgressAdmin(draft);
  const alerts = anamnesisAlertsAdmin(draft);
  const parq = parqSummaryAdmin(draft);
  const section = state.anamSection;

  const yesNo = (path, label, detailHtml = "") => {
    const value = getDraftPath(data, path);
    const btn = (v, text) => `<button type="button" class="yesno-btn ${value === v ? (v ? "sel-yes" : "sel-no") : ""}"
      aria-pressed="${value === v}" aria-label="${esc(label)}: ${text}"
      data-action="anam-yesno" data-path="${esc(path)}" data-value="${v}">${text}</button>`;
    return `<div class="yesno-field">
      <div class="yesno-head"><span>${esc(label)}</span>
      ${value === null || value === undefined ? `<span class="badge amber">não registrado — confirmar</span>` : ""}</div>
      <div class="yesno-row">${btn(true, "Sim")}${btn(false, "Não")}</div>
      ${detailHtml && (value === true || detailHtml.includes('value="') && !detailHtml.includes('value=""'))
        ? `<div class="yesno-detail">${detailHtml}</div>` : ""}
    </div>`;
  };
  const textField = (path, label, placeholder = "") => `
    <div><label for="anam-${esc(path)}">${esc(label)}</label>
    <input id="anam-${esc(path)}" data-anam-field="${esc(path)}"
      value="${esc(getDraftPath(data, path) ?? "")}" placeholder="${esc(placeholder)}">
    ${String(getDraftPath(data, path) ?? "").trim() === "" ? `<span class="field-hint">não registrado — confirmar</span>` : ""}</div>`;
  const numField = (path, label, unit, placeholder = "") => `
    <div><label for="anam-${esc(path)}">${esc(label)} (${esc(unit)})</label>
    <input id="anam-${esc(path)}" data-anam-field="${esc(path)}" data-anam-number="1"
      inputmode="decimal" value="${esc(getDraftPath(data, path) ?? "")}"
      placeholder="${esc(placeholder)}">
    ${getDraftPath(data, path) === null || getDraftPath(data, path) === undefined
      ? `<span class="field-hint">não registrado — confirmar</span>` : ""}</div>`;
  const textArea = (key, label, placeholder, rows = 3) => `
    <div><label for="anam-text-${key}">${esc(label)}</label>
    <textarea id="anam-text-${key}" data-anam-text="${key}" rows="${rows}"
      placeholder="${esc(placeholder)}">${esc(draft[key] || "")}</textarea>
    ${String(draft[key] || "").trim() === "" ? `<span class="field-hint">não registrado — confirmar</span>` : ""}</div>`;

  let body = "";
  if (section === "dados") {
    body = `<p class="small muted">Nome, nascimento, WhatsApp e e-mail ficam na aba
      Cadastro — aqui só o que é da anamnese. A frequência semanal também fica no
      Cadastro (uma vez só).</p>
      <div class="grid two">
        ${textField("address", "Endereço", "Rua, número, bairro, cidade")}
        ${textField("cpf", "CPF", "000.000.000-00")}
      </div>`;
  } else if (section === "historico") {
    body = `
      <div><label for="anam-lastMedicalVisit">Data da última consulta médica</label>
      <input id="anam-lastMedicalVisit" type="date" data-anam-field="lastMedicalVisit"
        value="${esc(data.lastMedicalVisit || "")}">
      ${!data.lastMedicalVisit ? `<span class="field-hint">não registrado — confirmar</span>` : ""}</div>
      ${yesNo("surgery", "Já fez alguma cirurgia?",
        textField("surgeryDetail", "Qual cirurgia? Quando? Há restrição?", "Ex.: joelho direito em 2023, liberado sem impacto"))}
      ${yesNo("fracture", "Já teve alguma fratura?",
        textField("fractureDetail", "Qual o local da fratura? Quando?", "Ex.: tornozelo esquerdo em 2020"))}
      ${yesNo("cardiovascularDisease", "Doença cardiovascular?",
        textField("cardiovascularDetail", "Qual? Em acompanhamento?", "Ex.: arritmia em acompanhamento com cardiologista"))}
      ${textArea("examsClearance", "Exames / liberação médica (quando houver)",
        "Ex.: liberação do cardiologista com restrição… Sem exame de rotina obrigatório.", 2)}`;
  } else if (section === "saude") {
    const imc = data.weightKg != null && data.heightCm
      ? (data.weightKg / ((data.heightCm / 100) ** 2)).toFixed(1).replace(".", ",") : null;
    body = `<div class="grid two">
      ${numField("weightKg", "Peso", "kg", "Ex.: 72,5")}
      ${numField("heightCm", "Altura", "cm", "Ex.: 168")}
      ${numField("tmbKcal", "TMB", "kcal/dia", "Ex.: 1650")}
      ${numField("restingHr", "FC de repouso", "bpm", "Ex.: 62")}
      ${numField("bpSystolic", "PA de repouso — sistólica", "mmHg", "Ex.: 120")}
      ${numField("bpDiastolic", "PA de repouso — diastólica", "mmHg", "Ex.: 80")}
      ${numField("fastingGlucose", "Glicemia de jejum", "mg/dL", "Ex.: 92")}
      ${textField("healthPlan", "Plano de saúde", "Qual plano? (ou “não tem”)")}
    </div>
    ${imc ? `<p class="small muted">IMC calculado: <strong>${imc} kg/m²</strong></p>` : ""}`;
  } else if (section === "patologias") {
    const subtypes = `<div><span class="lbl-like">Qual(is)? (siglas da ficha)</span>
      <div class="chip-row">${ADMIN_PSYCH_SUBTYPES.map((code) => {
        const on = data.psychiatric.subtypes.includes(code);
        return `<button type="button" class="chip ${on ? "on" : ""}" aria-pressed="${on}"
          aria-label="Transtorno ${code}" data-action="anam-subtype" data-code="${code}">${code}</button>`;
      }).join("")}</div></div>
      ${textField("psychiatric.detail", "Detalhe (qual, em acompanhamento?)", "Ex.: ansiedade em acompanhamento")}`;
    const diabetesType = `<div><span class="lbl-like">É diabetes tipo I?</span>
      <div class="yesno-row">
        <button type="button" class="yesno-btn ${data.diabetesType1 === true ? "sel-yes" : ""}"
          aria-pressed="${data.diabetesType1 === true}" data-action="anam-yesno"
          data-path="diabetesType1" data-value="true">Sim, tipo I</button>
        <button type="button" class="yesno-btn ${data.diabetesType1 === false ? "sel-no" : ""}"
          aria-pressed="${data.diabetesType1 === false}" data-action="anam-yesno"
          data-path="diabetesType1" data-value="false">Não é tipo I</button>
      </div></div>`;
    body = `
      ${yesNo("hypertension.has", "Hipertensão?")}
      ${yesNo("diabetes.has", "Diabetes?", diabetesType)}
      ${yesNo("cholesterol.has", "Colesterol alto?")}
      ${yesNo("psychiatric.has", "Transtorno psiquiátrico?", subtypes)}
      ${textArea("medication", "Medicação em uso (todas, numa lista só)",
        "Liste todas as medicações em uso, de qualquer patologia. Se não usa nenhuma, escreva “não usa”.")}`;
  } else if (section === "habitos") {
    body = `
      <div class="yesno-field"><div class="yesno-head"><span>Nível de atividade física</span>
      ${!data.activityLevel ? `<span class="badge amber">não registrado — confirmar</span>` : ""}</div>
      <div class="chip-row">${ADMIN_ACTIVITY_LEVELS.map((level) =>
        `<button type="button" class="chip ${data.activityLevel === level ? "on" : ""}"
          aria-pressed="${data.activityLevel === level}" data-action="anam-activity"
          data-level="${esc(level)}">${esc(level)}</button>`).join("")}</div></div>
      ${yesNo("smoker", "Fumante?",
        numField("cigarettesPerDay", "Quantidade diária", "cigarros/dia", "Ex.: 10"))}
      ${yesNo("stressed", "Sente-se estressado(a)?")}
      ${yesNo("alcohol", "Ingere álcool?",
        textField("alcoholFrequency", "Frequência", "Ex.: fins de semana, 2x por semana") +
        textField("alcoholQuantity", "Quantidade", "Ex.: 2–3 cervejas por vez"))}
      ${textArea("adherence", "Comportamento e adesão",
        "Gosta de treinar? Histórico de largar os treinos e por quê? Sono, preferências…")}`;
  } else if (section === "parq") {
    body = `<p class="small muted">Questionário PAR-Q de prontidão para atividade
      física. Qualquer <strong>SIM</strong> é alerta para avaliação/liberação médica
      antes de intensificar — indicativo para a sua decisão, sem diagnóstico e sem
      bloqueio automático.</p>
      <div><label for="anam-parq-date">Data da resposta do PAR-Q</label>
      <input id="anam-parq-date" type="date" data-anam-parq-date="1"
        value="${esc(draft.parqDate || "")}"></div>
      ${ADMIN_PARQ_QUESTIONS.map((q, i) => yesNo(`parq:${i}`, `${i + 1}. ${q}`)).join("")}
      <div class="parq-result ${parq.level}" role="status">${parq.level === "alert" ? "⚠ " : parq.level === "ok" ? "✓ " : ""}${esc(parq.text)}</div>`;
  } else {
    body = `
      <div class="alerts-box"><h3>Alertas para a prescrição</h3>
      ${alerts.length ? `<ul>${alerts.map((a) => `<li role="alert">⚠ ${esc(a)}</li>`).join("")}</ul>`
        : `<p class="small muted">Nenhum alerta das respostas registradas até aqui.${progress.pct < 100 ? " Complete as seções para o resumo ficar confiável." : ""}</p>`}
      </div>
      ${textArea("observations", "Observações da anamnese (texto livre)",
        "O que não coube nas seções: lesões, dores, restrições, experiência com treino… do seu jeito.", 5)}`;
  }

  return `
  <div class="anam-head">
    <div class="row spread"><strong>Anamnese interativa + PAR-Q</strong>
    <span class="badge red">${progress.pct}% · ${progress.answered}/${progress.total}</span></div>
    <div class="progress" role="progressbar" aria-valuenow="${progress.pct}"
      aria-valuemin="0" aria-valuemax="100" aria-label="Progresso da anamnese">
      <div style="width:${progress.pct}%"></div></div>
    <p class="small muted">Toque em Sim ou Não; o detalhe abre só quando é Sim.
    Cada informação aparece uma vez só. Pergunta sem resposta é “não registrado —
    confirmar”, nunca “sem problema”.</p>
    ${alerts.length ? `<div class="file-alert error" role="alert">⚠ ${esc(alerts[0])}${alerts.length > 1 ? ` (+${alerts.length - 1} alerta(s) na seção 7)` : ""}</div>` : ""}
  </div>
  <div class="tabs anam-sections" role="tablist" aria-label="Seções da anamnese">
    ${ADMIN_ANAM_SECTIONS.map((s) => `<button type="button" role="tab"
      aria-selected="${section === s.id}" class="tab ${section === s.id ? "active" : ""}"
      data-action="anam-section" data-section="${s.id}">${esc(s.label)}${s.id === "parq" && parq.yes ? ` ⚠ ${parq.yes} SIM` : ""}</button>`).join("")}
  </div>
  <div class="anam-body">${body}</div>
  <div class="save-row">
    <button type="button" class="btn red" data-action="save-anamnese">
      Salvar anamnese${state.anamDirty ? " •" : ""}</button>
    ${state.anamDirty ? `<span class="small muted">Alterações não salvas</span>` : ""}
  </div>`;
}

/* Relatório do painel no formato da versão do aluno (prévia/PDF):
   avaliações escolhidas por gest_id, em ordem cronológica. */
function adminReportObject(report, rows, normalized) {
  const byGest = new Map(rows.map((r, i) => [String(r.gest_id), normalized[i]]));
  const selected = (report.assessment_gest_ids || [])
    .map((id) => byGest.get(String(id))).filter(Boolean)
    .sort((a, b) => a.dateValue - b.dateValue);
  return {
    id: String(report.id),
    title: report.title || "Relatório sem título",
    period: report.period_label || "",
    summary: report.summary || report.resumo || "",
    nextSteps: String(report.next_steps || "").split(/\n+/).map((x) => x.trim()).filter(Boolean),
    assessments: selected
  };
}

function renderAdminAssessmentsTab(entry) {
  const d = state.adminData;
  const rows = entryRows(entry, d.assessments)
    .sort((a, b) => String(b.assessed_on).localeCompare(String(a.assessed_on)));
  const reports = entryRows(entry, d.assessmentReports)
    .sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
  const photos = entryRows(entry, d.assessmentPhotos);
  const normalized = rows.map((r, i) =>
    normalizeAssessment({...r, waist_hip_ratio: r.whr ?? r.waist_hip_ratio}, i));
  const evolution = assessmentEvolution(normalized);
  const canCreateReport = Boolean(entry.studentId && entry.gestId !== null &&
    entry.gestId !== undefined);
  const reportEditor = (report) => {
    const selected = new Set((report.assessment_gest_ids || []).map(String));
    return `<article class="report-editor" id="report-${esc(report.id)}">
      <div class="row spread">
        <h3>${esc(report.title || "Relatório sem título")}</h3>
        <span class="badge ${report.approved ? "green" : "amber"}">
          ${report.approved ? "Aprovado — aluno vê" : "Rascunho — aluno não vê"}</span>
      </div>
      <label for="report-title-${esc(report.id)}">Título</label>
      <input id="report-title-${esc(report.id)}" value="${esc(report.title || "")}">
      <label for="report-period-${esc(report.id)}">Período</label>
      <input id="report-period-${esc(report.id)}" value="${esc(report.period_label || "")}"
        placeholder="Ex.: 10/08/2026 a 14/12/2026">
      <label for="report-steps-${esc(report.id)}">Próximos passos (um por linha)</label>
      <textarea id="report-steps-${esc(report.id)}" rows="3">${esc(report.next_steps || "")}</textarea>
      <span class="lbl-like">Avaliações que entram na comparação</span>
      ${rows.length ? `<div class="check-list">${rows.map((r) => {
        const n = normalized.find((a) => String(a.id) === String(r.id));
        return `<label class="check-item">
          <input type="checkbox" data-report-assessment="${esc(report.id)}"
            value="${esc(r.gest_id)}" ${selected.has(String(r.gest_id)) ? "checked" : ""}>
          <span>${esc(n?.dateLabel || r.assessed_on)} — ${esc(n?.label || r.type)}${r.weight_kg ? ` · ${esc(String(r.weight_kg).replace(".", ","))} kg` : ""}</span>
        </label>`;
      }).join("")}</div>` : `<p class="small muted">Este aluno ainda não tem avaliações sincronizadas.</p>`}
      <div class="save-row">
        <button type="button" class="btn red small" data-action="save-report"
          data-id="${esc(report.id)}">Salvar relatório</button>
        ${switchHtml("toggle-report-approved", Boolean(report.approved),
          "Aprovado para o aluno", `data-id="${esc(report.id)}"`)}
      </div>
      <p class="small muted">Só relatório aprovado aparece na aba Avaliações do aluno.
      Aprovar/desaprovar já salva o que estiver editado acima.</p>
      <details class="assess-item assess-preview">
        <summary><span class="assess-item-main"><strong>Prévia do aluno</strong>
          <span>${report.approved ? "Versão aprovada que o aluno vê" : "Rascunho: o aluno ainda não vê"}</span></span></summary>
        <div class="assess-detail">
          ${renderAssessmentReports([adminReportObject(report, rows, normalized)],
            {source: "admin", studentName: entry.name})}
        </div>
      </details>
    </article>`;
  };
  const posturalAssessments = normalized.filter((a) =>
    a.isPostural || a.studentSummary || a.posturalTechnical.length);
  return `
  ${evolution.length ? `<section aria-label="Evolução do aluno">
    <h3>Evolução</h3>
    <div class="assess-evolution">${evolution.map((card) => {
      const presentation = aDeltaPresentation(card.delta,
        {body_fat: "down", lean_mass: "up", fat_mass: "down"}[card.key]);
      return `<article class="assess-evolution-card">
        <span class="assess-evolution-label">${esc(card.label)}</span>
        <strong>${esc(aFmtUnit(card.latest, card.unit, card.decimals))}</strong>
        <span class="assess-evolution-delta tone-${presentation.tone}">${card.delta === null
          ? "primeira avaliação registrada"
          : `${presentation.arrow} ${esc(aFmtDelta(card.delta, card.unit, card.decimals))} desde ${esc(card.firstDateLabel)}`}</span>
        <span class="assess-evolution-date">última em ${esc(card.latestDateLabel)}</span>
      </article>`;
    }).join("")}</div>
    ${renderAssessCharts(normalized)}
  </section>` : ""}
  ${renderAnthropometrySheet(normalized, "admin")}
  ${renderClassificationRulers(normalized)}
  ${posturalAssessments.length ? `<section aria-label="Postural completa">
    <h3>Postural — visão completa</h3>
    <p class="small muted">Resumo do aluno separado dos dados técnicos (só para você) e das fotos das 4 vistas.</p>
    ${posturalAssessments.map((a) => `<article class="assess-report">
      <h4>${esc(a.dateLabel || "Sem data")} — ${esc(a.label)}</h4>
      ${renderAssessmentDetail(a, "admin")}
    </article>`).join("")}
  </section>` : ""}
  <section aria-label="Relatórios do aluno">
    <div class="row spread"><h3>Relatórios</h3>
    <button type="button" class="btn red small" data-action="create-report"
      ${canCreateReport ? "" : "disabled"}>Novo relatório</button></div>
    ${canCreateReport ? "" : `<p class="small muted">Para criar relatório aqui, o aluno precisa
      ter ficha do GEST_TE e acesso ao app (student_id). Relatórios existentes dá para
      editar e aprovar mesmo assim.</p>`}
    ${reports.length ? reports.map(reportEditor).join("")
      : `<p class="muted">Nenhum relatório para este aluno ainda.</p>`}
  </section>
  <section aria-label="Histórico de avaliações">
    <h3>Histórico de avaliações</h3>
    ${rows.length ? `<div class="assess-history">${rows.map((r, i) => {
      const a = normalized[i];
      const chips = [
        a.weightKg !== null ? aFmtUnit(a.weightKg, "kg") : "",
        a.bodyFatPct !== null ? `${aFmt(a.bodyFatPct, 1)}% de gordura` : ""
      ].filter(Boolean);
      return `<details class="assess-item" ${i === 0 ? "open" : ""}>
        <summary><span class="assess-item-main">
          <strong>${esc(a.dateLabel || "Sem data")}</strong><span>${esc(a.label)}</span></span>
          ${chips.length ? `<span class="assess-item-chips">${chips.map((c) =>
            `<span class="badge">${esc(c)}</span>`).join("")}</span>` : ""}</summary>
        <div class="assess-detail">${renderAssessmentDetail(a, "admin")}
          <div class="switch-row">${switchHtml("toggle-assessment-shared",
            r.shared !== false, "Aparece para o aluno", `data-id="${esc(r.id)}"`)}
          </div>
        </div></details>`;
    }).join("")}</div>`
    : `<p class="muted">Nenhuma avaliação sincronizada para este aluno ainda.
       As avaliações são criadas no GEST_TE e chegam aqui na sincronização.</p>`}
  </section>
  ${photos.length ? `<section aria-label="Fotos posturais">
    <h3>Fotos posturais (privadas)</h3>
    ${photos.map((p) => `<div class="photo-row">
      <span>${esc(aPostureView(p.kind || p.caption)?.label || p.caption || p.kind || "Foto postural")}</span>
      ${switchHtml("toggle-photo-shared", Boolean(p.shared_with_student),
        "Compartilhar com o aluno", `data-id="${esc(p.id)}"`)}
    </div>`).join("")}
    <p class="small muted">Foto só aparece para o aluno com o interruptor ligado.
    A imagem em si continua no caminho privado; anexar foto nova é no GEST_TE nesta fase.</p>
  </section>` : ""}
  <p class="assess-disclaimer">${esc(ASSESS_DISCLAIMER)}</p>`;
}

function renderTreinoTab(entry) {
  const d = state.adminData;
  if (!entry.hasPortal) {
    return `<div class="file-alert" role="note">Este aluno ainda não tem acesso ao
      app (sem registro em students/código). O treino dele é montado no GEST_TE;
      quando o acesso for criado e sincronizado, treino e sessões aparecem aqui.</div>`;
  }
  const studentWorkouts = d.workouts.filter((w) => w.student_id === entry.studentId)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const workout = studentWorkouts.find((w) => w.id === state.selectedAdminWorkoutId) ||
    studentWorkouts[0];
  if (workout) state.selectedAdminWorkoutId = workout.id;
  const workoutExercises = workout ? d.workoutExercises
    .filter((we) => we.workout_id === workout.id)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)) : [];
  const exerciseById = Object.fromEntries(d.exercises.map((e) => [e.id, e]));
  const groups = ["TODOS", ...new Set(d.exercises.map((e) => e.muscle_group))].sort();
  const library = d.exercises.filter((e) =>
    state.exerciseGroupFilter === "TODOS" || e.muscle_group === state.exerciseGroupFilter);
  const sessions = d.sessions.filter((s) => s.student_id === entry.studentId)
    .sort((a, b) => new Date(b.started_at) - new Date(a.started_at));
  return `
  <section aria-label="Treinos do aluno">
    <div class="row spread"><h3>Treinos do aluno</h3>
    <span class="row" style="gap:8px">
    ${workout ? `<button type="button" class="btn red small" data-action="open-prescrever" data-student-id="${entry.studentId}" data-workout-id="${workout.id}">Prescrever em cards (grupos)</button>` : ""}
    <button type="button" class="btn ghost small" data-action="create-workout">Novo treino</button></span></div>
    <p class="small muted">Montar/ajustar o treino (arrastar cards, bi-set/tri-set/grupo, trocar equivalentes) é no <strong>Prescrever</strong>, salvando só ao aprovar. Abaixo ficam os campos do treino, a biblioteca e as sessões.</p>
    <div class="tabs">${studentWorkouts.map((w) =>
      `<button type="button" class="tab ${workout?.id === w.id ? "active" : ""}"
        data-action="select-admin-workout" data-id="${w.id}">${esc(w.name)}</button>`).join("")}</div>
    ${workout ? `
      <div class="grid two">
        <div><label>Nome</label><input data-workout-field="name" value="${esc(workout.name)}"></div>
        <div><label>Título</label><input data-workout-field="title" value="${esc(workout.title || "")}"></div>
        <div><label>Microciclo (nome)</label><input data-workout-field="microcycle_name" value="${esc(workout.microcycle_name || "")}" placeholder="Ex.: Corretivo de fortalecimento"></div>
        <div><label>Microciclo — início</label><input type="date" data-workout-field="microcycle_starts_on" value="${esc(String(workout.microcycle_starts_on || "").slice(0, 10))}"></div>
        <div><label>Microciclo — fim</label><input type="date" data-workout-field="microcycle_ends_on" value="${esc(String(workout.microcycle_ends_on || "").slice(0, 10))}"></div>
        <div><label>Objetivo</label><input data-workout-field="objective" value="${esc(workout.objective || "")}"></div>
        <div><label>Aquecimento</label><input data-workout-field="warmup" value="${esc(workout.warmup || "")}"></div>
        <div><label>Cardio semanal (min)</label><input type="number" min="0" step="5" data-workout-field="cardio_weekly_minutes" value="${workout.cardio_weekly_minutes ?? ""}" placeholder="—"></div>
        <div><label>Mobilidade</label><input data-workout-field="mobility" value="${esc(workout.mobility || "")}" placeholder="Vazio = não aparece para o aluno"></div>
      </div>
      <p class="small muted">Editar um campo já salva (ao sair do campo) e aparece para o aluno ao entrar novamente.</p>
      <h3>Exercícios</h3>
      ${workoutExercises.map((we, i) => {
        const ex = exerciseById[we.exercise_id] || {};
        return `<div class="card admin-exercise-card" style="box-shadow:none">
          <div class="ex-head-row">${exerciseThumb(ex, "ex-thumb-xl")}
            <div class="ex-head-main"><strong>${i + 1}. ${esc(ex.name || "Exercício removido")}</strong>
            <span class="badge">${esc(ex.muscle_group || "")}</span>
            ${ex.gif_url ? `<span class="small muted">Toque no GIF para ampliar</span>` : `<span class="small muted">Sem GIF neste exercício</span>`}
            ${ex.video_url ? videoButton(ex) : ""}</div>
          </div>
          <div class="inline-fields">
            <div><label>Séries</label><input type="number" min="1" max="20" data-we-field="sets" data-id="${we.id}" value="${we.sets}"></div>
            <div><label>Reps</label><input data-we-field="reps" data-id="${we.id}" value="${esc(we.reps)}"></div>
            <div><label>Carga kg</label><input type="number" step="0.5" min="0" data-we-field="prescribed_load_kg" data-id="${we.id}" value="${we.prescribed_load_kg ?? ""}"></div>
            <div><label>Descanso s</label><input type="number" min="0" step="5" data-we-field="rest_seconds" data-id="${we.id}" value="${we.rest_seconds}"></div>
            <div><label>Ordem</label><input type="number" data-we-field="sort_order" data-id="${we.id}" value="${we.sort_order}"></div>
            <div><label>Bloco (grupo)</label><input type="number" min="1" step="1" data-we-field="biset_group" data-id="${we.id}" value="${we.biset_group ?? ""}" placeholder="—" title="Mesmo número em exercícios seguidos = bloco unido: 2 = BI-SET, 3 = TRI-SET, 4+ = GRUPO, sem descanso entre eles e descanso único no último. Para montar grupos, prefira o Prescrever em cards. Vazio = fora de bloco."></div>
          </div>
          <div><label>Observações / PSE e RIR alvo</label><input data-we-field="notes" data-id="${we.id}" value="${esc(we.notes || "")}" placeholder="Ex.: PSE alvo 7–8, RIR alvo 2–3"></div>
          <button type="button" class="btn light small" data-action="remove-workout-exercise" data-id="${we.id}" style="margin-top:10px">Remover do treino</button>
        </div>`;
      }).join("") || "<p>Nenhum exercício neste treino.</p>"}
      <h3>Adicionar da biblioteca</h3>
      <div class="grid two">
        <div><label>Grupamento</label><select id="library-group">
          ${groups.map((g) => `<option ${g === state.exerciseGroupFilter ? "selected" : ""}>${esc(g)}</option>`).join("")}
        </select></div>
        <div><label>Exercício</label><select id="library-exercise">
          ${library.map((e) => `<option value="${e.id}" ${e.id === (library.find((x) => x.id === state.libraryExerciseId) || library[0])?.id ? "selected" : ""}>${esc(e.name)} (${esc(e.muscle_group)})</option>`).join("")}
        </select></div>
      </div>
      ${(() => { const sel = library.find((x) => x.id === state.libraryExerciseId) || library[0];
        return sel ? `<div class="ex-preview">${exerciseThumb(sel, "ex-thumb-lg")}
          <div class="ex-head-main"><strong>${esc(sel.name)}</strong>
          <span class="badge">${esc(sel.muscle_group)}</span>
          ${sel.gif_url ? `<span class="small muted">Toque no GIF para ampliar</span>` : `<span class="small muted">Sem GIF neste exercício</span>`}
          ${sel.video_url ? videoButton(sel) : ""}</div></div>` : ""; })()}
      <button type="button" class="btn" data-action="add-workout-exercise" style="margin-top:12px">Adicionar ao treino</button>
      <div class="library-list" aria-label="Exercícios da biblioteca com GIF">
        ${library.slice(0, 80).map((e) => `<div class="library-row">${exerciseThumb(e)}
          <div class="ex-head-main"><strong>${esc(e.name)}</strong>
          <span class="small muted">${esc(e.muscle_group)}${e.gif_url ? "" : " · sem GIF"}</span>
          ${!e.gif_url && e.video_url ? videoButton(e) : ""}</div>
          <button type="button" class="btn ghost small" data-action="add-workout-exercise" data-id="${e.id}">Adicionar</button>
        </div>`).join("")}
        ${library.length > 80 ? `<p class="small muted">Mostrando 80 de ${library.length} exercícios — escolha um grupamento para ver os demais com GIF.</p>` : ""}
      </div>
    ` : "<p>Crie o primeiro treino deste aluno.</p>"}
  </section>
  <section aria-label="Biblioteca de exercícios">
    <h3>Biblioteca de exercícios</h3>
    <p class="muted small">${d.exercises.length} exercícios cadastrados.</p>
    <div class="grid two">
      <div><label>Nome</label><input id="new-ex-name"></div>
      <div><label>Grupo</label><input id="new-ex-group" placeholder="PEITO"></div>
      <div><label>URL do GIF</label><input id="new-ex-gif" placeholder="assets/gifs/... ou https://..."></div>
      <div><label>URL do vídeo</label><input id="new-ex-video" placeholder="https://..."></div>
    </div>
    <button type="button" class="btn ghost" data-action="create-exercise" style="margin-top:12px">Cadastrar exercício</button>
  </section>
  <section aria-label="Sessões registradas">
    <h3>Sessões registradas</h3>
    ${sessions.length ? sessions.map((s) => {
      const w = d.workouts.find((x) => x.id === s.workout_id);
      const logs = d.setLogs.filter((l) => l.session_id === s.id);
      return `<details class="card" style="box-shadow:none">
        <summary><strong>${esc(w?.name || "Treino")}</strong> — ${fmtDate(s.started_at)}
          <span class="badge">${fmtTime(s.total_seconds || 0)}</span>
          <span class="badge">PSE ${s.session_rpe ?? "—"}</span>
          <span class="badge">${logs.length} séries</span></summary>
        ${s.comment ? `<p><strong>Comentário:</strong> ${esc(s.comment)}</p>` : ""}
        <div class="table-wrap"><table><thead><tr><th>Exercício</th><th>Série</th><th>Reps</th><th>Carga</th><th>Tempo</th><th>PSE</th></tr></thead><tbody>
        ${logs.sort((a, b) => a.set_number - b.set_number).map((l) => {
          const we = d.workoutExercises.find((x) => x.id === l.workout_exercise_id);
          const ex = we ? exerciseById[we.exercise_id] : null;
          return `<tr><td>${esc(ex?.name || "Exercício")}</td><td>${l.set_number}</td><td>${l.reps_done ?? "—"}</td><td>${l.load_kg ?? "—"} kg</td><td>${fmtTime(l.duration_seconds || 0)}</td><td>${l.rpe ?? "—"}</td></tr>`;
        }).join("")}
        </tbody></table></div>
      </details>`;
    }).join("") : "<p>Nenhuma sessão registrada para este aluno ainda.</p>"}
  </section>`;
}

/* ---------- Financeiro do painel (Fase 2) ---------- */
function finCharges() { return state.adminData?.monthlyCharges || []; }
function finMonthCharges() {
  const month = state.finMonth || finMonthOf();
  return finSortCharges(finCharges().filter((c) =>
    finChargeMonth(c) === month));
}
function finKindLabel(kind) {
  return kind === "pacote" ? "Pacote" : kind === "avulsa" ? "Avulsa" : "Mensalidade";
}
function finSessionTypeLabel(type) {
  return type === "aula_dada" ? "Aula dada"
    : type === "falta_sem_aviso" ? "Falta sem aviso (descontou)"
    : "Falta com aviso (não descontou)";
}
function renderChargeEditor(c) {
  const id = esc(c.id);
  return `<div class="fin-editor">
    <div class="grid two">
      <div><label>Valor (R$)</label>
        <input id="fin-amount-${id}" inputmode="decimal" value="${fmtMoneyBR(c.amount)}"></div>
      <div><label>Já pago (R$)</label>
        <input id="fin-paid-amount-${id}" inputmode="decimal" value="${fmtMoneyBR(finChargePaidAmount(c))}"></div>
      <div><label>Vence dia</label>
        <input id="fin-due-${id}" inputmode="numeric" value="${c.due_day ?? ""}" placeholder="—"></div>
      <div><label>Forma de pagamento</label>
        <input id="fin-method-${id}" value="${esc(c.payment_method || "")}" placeholder="Pix, cartão…"></div>
      <div><label>Pago em</label>
        <input id="fin-paid-on-${id}" type="date" value="${esc(String(c.paid_on || "").slice(0, 10))}"></div>
      <div><label>Descrição</label>
        <input id="fin-desc-${id}" value="${esc(c.description || "")}"></div>
      ${c.kind === "pacote" ? `
      <div><label>Total de aulas do pacote</label>
        <input id="fin-sessions-total-${id}" inputmode="numeric" value="${c.sessions_total ?? ""}"></div>
      <div><label>Aulas já usadas</label>
        <input id="fin-sessions-used-${id}" inputmode="numeric" value="${c.sessions_used ?? 0}"></div>
      <div><label>Início do pacote</label>
        <input id="fin-starts-${id}" type="date" value="${esc(String(c.starts_on || "").slice(0, 10))}"></div>
      <div><label>Validade até</label>
        <input id="fin-valid-${id}" type="date" value="${esc(String(c.valid_until || "").slice(0, 10))}"></div>` : ""}
    </div>
    <label>Observações</label>
    <input id="fin-notes-${id}" value="${esc(c.notes || "")}">
    <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">
      <button type="button" class="btn red small" data-action="fin-save" data-id="${id}">Salvar</button>
      <button type="button" class="btn ghost small" data-action="fin-edit" data-id="">Cancelar</button>
      ${c.kind !== "mensalidade" ? `<button type="button" class="btn ghost small" data-action="fin-delete" data-id="${id}">Excluir</button>` : ""}
    </div>
  </div>`;
}
function renderChargeRow(c) {
  const status = finChargeStatus(c);
  const paidAmount = finChargePaidAmount(c);
  const balance = finPackageBalance(c);
  const log = Array.isArray(c.session_log) ? c.session_log : [];
  const expired = c.kind === "pacote" && c.valid_until &&
    String(c.valid_until).slice(0, 10) < new Date().toISOString().slice(0, 10);
  return `<div class="fin-row ${status}">
    <button type="button" class="fin-check ${status === "pago" ? "on" : ""}"
      role="checkbox" aria-checked="${status === "pago"}"
      aria-label="${status === "pago" ? "Pago — toque para desmarcar" : "Em aberto — toque para marcar pago"}: ${esc(c.student_name)}"
      data-action="fin-toggle-paid" data-id="${esc(c.id)}">${status === "pago" ? "✓" : ""}</button>
    <div class="fin-main">
      <div class="fin-head"><strong>${esc(c.student_name)}</strong>
        <span class="badge ${c.kind === "pacote" ? "amber" : ""}">${finKindLabel(c.kind)}</span>
        <span class="badge ${status === "pago" ? "green" : status === "parcial" ? "amber" : "red"}">
          ${status === "pago" ? "Pago" : status === "parcial" ? "Parcial" : "Em aberto"}</span></div>
      <div class="list-item-meta">${esc(c.description || finKindLabel(c.kind))}
        ${c.due_day ? ` · vence dia ${c.due_day}` : ""}
        ${status === "parcial" ? ` · pago R$ ${fmtMoneyBR(paidAmount)} de R$ ${fmtMoneyBR(c.amount)}` : ""}
        ${c.paid_on ? ` · pago em ${adminFmtDay(String(c.paid_on).slice(0, 10))}` : ""}
        ${c.payment_method ? ` · ${esc(c.payment_method)}` : ""}</div>
      ${c.kind === "pacote" ? `<div class="fin-package">
        <strong>Saldo: ${balance} de ${c.sessions_total} aulas</strong>
        <span class="muted">(${c.sessions_used || 0} usadas${c.valid_until ? ` · validade ${adminFmtDay(String(c.valid_until).slice(0, 10))}` : ""}${expired ? " · VENCIDO" : ""})</span>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:8px">
          <button type="button" class="btn light small" data-action="fin-session" data-id="${esc(c.id)}" data-type="aula_dada">Registrar aula</button>
          <button type="button" class="btn ghost small" data-action="fin-session" data-id="${esc(c.id)}" data-type="falta_sem_aviso">Falta sem aviso</button>
          <button type="button" class="btn ghost small" data-action="fin-session" data-id="${esc(c.id)}" data-type="falta_com_aviso">Falta com aviso</button>
          ${log.length ? `<button type="button" class="btn ghost small" data-action="fin-undo-session" data-id="${esc(c.id)}">Desfazer última</button>` : ""}
        </div>
        ${log.length ? `<details class="fin-log"><summary>Histórico (${log.length})</summary>
          ${[...log].reverse().map((l) => `<div class="small">${adminFmtDay(l.date)} — ${finSessionTypeLabel(l.type)}${l.note ? ` · ${esc(l.note)}` : ""}</div>`).join("")}
        </details>` : ""}
      </div>` : ""}
      ${state.finEditingId === String(c.id) ? renderChargeEditor(c) : ""}
    </div>
    <div class="fin-amount">
      <strong>R$ ${fmtMoneyBR(c.amount)}</strong>
      <button type="button" class="btn ghost small" data-action="fin-edit" data-id="${esc(c.id)}">Editar</button>
    </div>
  </div>`;
}
/* ---------- Relatório de entradas (gráficos SVG, sem biblioteca) ---------- */
function finAxisMoney(v) {
  if (!v) return "0";
  if (Math.abs(v) >= 1000) {
    return `${(v / 1000).toFixed(v % 1000 === 0 ? 0 : 1).replace(".", ",")} mil`;
  }
  return String(Math.round(v));
}
function finReportSelection() {
  const baseMonth = state.finMonth || finMonthOf();
  if (!state.finReportYear) {
    state.finReportYear = Number(baseMonth.slice(0, 4));
    state.finReportPart = finReportPartFor(state.finReportPeriod, baseMonth);
  }
  return {period: state.finReportPeriod, year: state.finReportYear,
    part: state.finReportPart || 1};
}
function renderFinBarsChart(data, selectedMonth) {
  const W = 360, H = 216, padL = 40, padR = 6, padT = 16, padB = 26;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const max = Math.max(1, ...data.months.map((m) => Math.max(m.total, m.recebido)));
  const y = (v) => padT + plotH * (1 - v / max);
  const groupW = plotW / data.months.length;
  const barW = Math.min(16, groupW * 0.32);
  const grid = [0, 0.5, 1].map((f) => {
    const v = max * f, gy = y(v);
    return `<line class="fin-chart-grid" x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}"></line>
      <text class="fin-chart-axis" x="${padL - 5}" y="${(gy + 3).toFixed(1)}" text-anchor="end">${finAxisMoney(v)}</text>`;
  }).join("");
  const groups = data.months.map((m, i) => {
    const cx = padL + groupW * i + groupW / 2;
    const sel = m.month === selectedMonth;
    const bar = (v, dx, cls) =>
      `<rect class="${cls}" x="${(cx + dx).toFixed(1)}" y="${y(v).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, padT + plotH - y(v)).toFixed(1)}" rx="3"></rect>`;
    return `<g class="fin-chart-group ${sel ? "selected" : ""}" data-action="fin-report-month" data-month="${m.month}" role="button" aria-label="${esc(finMonthLabel(m.month))}: recebido ${esc(finMoneyBR(m.recebido))}, a receber ${esc(finMoneyBR(m.total))}">
      <title>${esc(finMonthLabel(m.month))} — recebido ${esc(finMoneyBR(m.recebido))} · a receber ${esc(finMoneyBR(m.total))} · em aberto ${esc(finMoneyBR(m.aberto))}</title>
      <rect class="fin-chart-hit" x="${(padL + groupW * i).toFixed(1)}" y="${padT}" width="${groupW.toFixed(1)}" height="${plotH}"></rect>
      ${bar(m.total, -barW - 1.5, "fin-bar-total")}
      ${bar(m.recebido, 1.5, "fin-bar-received")}
      <text class="fin-chart-month ${sel ? "selected" : ""}" x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle">${m.label}</text>
    </g>`;
  }).join("");
  return `<svg class="fin-chart" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Barras mensais de ${esc(data.label)}: recebido ${esc(finMoneyBR(data.recebido))} de ${esc(finMoneyBR(data.total))} a receber">
    ${grid}${groups}</svg>
    <p class="fin-chart-legend"><span class="fin-swatch received"></span> Recebido
      <span class="fin-swatch total"></span> A receber · toque num mês para detalhar</p>`;
}
function renderFinCumulativeChart(data) {
  const W = 360, H = 176, padL = 40, padR = 10, padT = 20, padB = 26;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const max = Math.max(1, data.recebido);
  const x = (i) => data.months.length === 1 ? padL + plotW / 2
    : padL + plotW * (i / (data.months.length - 1));
  const y = (v) => padT + plotH * (1 - v / max);
  const pts = data.months.map((m, i) =>
    `${x(i).toFixed(1)},${y(m.acumulado).toFixed(1)}`).join(" ");
  const area = `${padL},${(padT + plotH).toFixed(1)} ${pts} ` +
    `${x(data.months.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)}`;
  const grid = [0, 0.5, 1].map((f) => {
    const v = max * f, gy = y(v);
    return `<line class="fin-chart-grid" x1="${padL}" y1="${gy.toFixed(1)}" x2="${W - padR}" y2="${gy.toFixed(1)}"></line>
      <text class="fin-chart-axis" x="${padL - 5}" y="${(gy + 3).toFixed(1)}" text-anchor="end">${finAxisMoney(v)}</text>`;
  }).join("");
  return `<svg class="fin-chart" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Recebido acumulado em ${esc(data.label)}: ${esc(finMoneyBR(data.recebido))} no período">
    ${grid}
    <polygon class="fin-area" points="${area}"></polygon>
    <polyline class="fin-line" points="${pts}"></polyline>
    ${data.months.map((m, i) =>
      `<circle class="fin-dot" cx="${x(i).toFixed(1)}" cy="${y(m.acumulado).toFixed(1)}" r="3.5"><title>${esc(finMonthLabel(m.month))}: acumulado ${esc(finMoneyBR(m.acumulado))}</title></circle>
       <text class="fin-chart-month" x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle">${m.label}</text>`).join("")}
    <text class="fin-chart-value" x="${(W - padR).toFixed(1)}" y="${Math.max(12, y(data.recebido) - 8).toFixed(1)}" text-anchor="end">${esc(finMoneyBR(data.recebido))}</text>
  </svg>`;
}
function renderFinKindChart(data) {
  const kinds = [["mensalidade", "Mensalidades"], ["pacote", "Pacotes"],
    ["avulsa", "Avulsas"]];
  const W = 360, rowH = 34, H = kinds.length * rowH + 8;
  const labelW = 92, valueW = 118, trackW = W - labelW - valueW;
  const max = Math.max(1, ...kinds.map(([k]) => data.byKindTotal[k]));
  return `<svg class="fin-chart" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="Recebido por tipo em ${esc(data.label)}: mensalidades ${esc(finMoneyBR(data.byKind.mensalidade))}, pacotes ${esc(finMoneyBR(data.byKind.pacote))}, avulsas ${esc(finMoneyBR(data.byKind.avulsa))}">
    ${kinds.map(([kind, label], i) => {
      const received = data.byKind[kind], totalKind = data.byKindTotal[kind];
      const pct = data.recebido > 0 ? (received / data.recebido) * 100 : 0;
      const yy = 6 + i * rowH;
      return `<g><title>${label}: recebido ${esc(finMoneyBR(received))} de ${esc(finMoneyBR(totalKind))} a receber</title>
        <text class="fin-kind-label" x="0" y="${yy + 16}">${label}</text>
        <rect class="fin-kind-track" x="${labelW}" y="${yy + 4}" width="${(trackW * totalKind / max).toFixed(1)}" height="14" rx="7"></rect>
        <rect class="fin-kind-bar ${kind}" x="${labelW}" y="${yy + 4}" width="${(trackW * received / max).toFixed(1)}" height="14" rx="7"></rect>
        <text class="fin-kind-value" x="${W}" y="${yy + 16}" text-anchor="end">${esc(finMoneyBR(received))} · ${pct.toFixed(0)}%</text>
      </g>`;
    }).join("")}
  </svg>
  <p class="fin-chart-legend">Barra cheia = recebido; fundo = a receber do tipo no período.</p>`;
}
function renderFinReport() {
  const sel = finReportSelection();
  const data = finReportData(finCharges(), sel.period, sel.year, sel.part);
  const period = finReportPeriod(sel.period);
  const selected = data.months.find((m) => m.month === state.finReportMonth) ||
    data.melhorMes || data.months[0];
  const pct = data.pctRecebido.toFixed(1).replace(".", ",");
  return `
    <div class="tabs" role="tablist" aria-label="Período do relatório">
      ${FIN_REPORT_PERIODS.map((p) =>
        `<button type="button" role="tab" aria-selected="${sel.period === p.id}"
          class="tab ${sel.period === p.id ? "active" : ""}"
          data-action="fin-report-period" data-period="${p.id}">${p.label}</button>`).join("")}
    </div>
    <div class="row spread" style="align-items:center;margin:10px 0">
      <button type="button" class="btn ghost small" data-action="fin-report-year" data-delta="-1" ${sel.year <= 2027 ? "disabled" : ""}>‹</button>
      <strong>${esc(data.label)}</strong>
      <button type="button" class="btn ghost small" data-action="fin-report-year" data-delta="1">›</button>
    </div>
    ${period.parts > 1 ? `<div class="tabs" role="tablist" aria-label="Parte do ano">
      ${Array.from({length: period.parts}, (_, i) => i + 1).map((p) =>
        `<button type="button" role="tab" aria-selected="${sel.part === p}"
          class="tab ${sel.part === p ? "active" : ""}"
          data-action="fin-report-part" data-part="${p}">${p}º ${sel.period === "trimestral" ? "tri" : "sem"}</button>`).join("")}
    </div>` : ""}
    ${state.finNotice ? `<p class="file-notice ${state.finNotice.kind === "error" ? "error" : "ok"}" role="status">${esc(state.finNotice.text)}</p>` : ""}
    <div class="fin-totals">
      <div class="ok"><span>Recebido</span><strong>${esc(finMoneyBR(data.recebido))}</strong></div>
      <div><span>A receber</span><strong>${esc(finMoneyBR(data.total))}</strong></div>
      <div class="open"><span>Em aberto</span><strong>${esc(finMoneyBR(data.aberto))}</strong></div>
      <div><span>% recebido</span><strong>${pct}%</strong></div>
      <div><span>Média mensal</span><strong>${esc(finMoneyBR(data.mediaMensal))}</strong></div>
      <div><span>Melhor mês</span><strong>${data.melhorMes
        ? `${esc(finMonthLabel(data.melhorMes.month).replace(/ de \d+$/, ""))} · ${esc(finMoneyBR(data.melhorMes.recebido))}`
        : "—"}</strong></div>
    </div>
    ${data.count === 0 ? `<p class="muted">Nenhuma cobrança lançada em ${esc(data.label.toLowerCase())} ainda.
      As entradas aparecem aqui conforme as mensalidades e pacotes forem lançados e marcados como pagos.</p>` : ""}
    <h3>Entradas por mês</h3>
    ${renderFinBarsChart(data, selected.month)}
    <div class="fin-report-detail" aria-live="polite">
      <strong style="text-transform:capitalize">${esc(finMonthLabel(selected.month))}</strong> —
      recebido <strong>${esc(finMoneyBR(selected.recebido))}</strong> ·
      a receber ${esc(finMoneyBR(selected.total))} ·
      em aberto ${esc(finMoneyBR(selected.aberto))}<br>
      <span class="small muted">Mensalidades ${esc(finMoneyBR(selected.byKind.mensalidade))} ·
      pacotes ${esc(finMoneyBR(selected.byKind.pacote))} ·
      avulsas ${esc(finMoneyBR(selected.byKind.avulsa))} (recebido)</span>
    </div>
    <h3>Recebido acumulado</h3>
    ${renderFinCumulativeChart(data)}
    <h3>Por tipo</h3>
    ${renderFinKindChart(data)}
    <div class="fin-report-table" role="table" aria-label="Resumo mês a mês">
      <div class="fin-report-row head" role="row"><span>Mês</span><span>Recebido</span><span>A receber</span><span>Em aberto</span></div>
      ${data.months.map((m) =>
        `<button type="button" class="fin-report-row ${m.month === selected.month ? "selected" : ""}"
          data-action="fin-report-month" data-month="${m.month}">
          <span style="text-transform:capitalize">${esc(finMonthLabel(m.month).replace(/ de \d+$/, ""))}</span>
          <span>${esc(finMoneyBR(m.recebido))}</span>
          <span>${esc(finMoneyBR(m.total))}</span>
          <span>${esc(finMoneyBR(m.aberto))}</span></button>`).join("")}
    </div>
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:12px">
      <button type="button" class="btn red small" data-action="fin-report-copy">Copiar resumo</button>
      <button type="button" class="btn ghost small" data-action="fin-report-download">Baixar resumo (.txt)</button>
    </div>`;
}

/* ---------- Formulários pendentes (cadastro+anamnese) ----------
   Código por pessoa de uso único; aluno preenche, cai pendente aqui;
   aprovar novo cria ficha + código do app automático; vincular mostra
   de→para (só vazios marcados por padrão). Nada sobrescreve sem marcar. */
function formSubmissions() { return state.adminData?.formSubmissions || []; }
function selectedSubmission() {
  return formSubmissions().find((s) => s.id === state.selectedSubmissionId) || null;
}
function renderFormularios() {
  const pending = formPendingSubmissions(formSubmissions());
  const sub = selectedSubmission();
  const entries = adminEntries().filter((e) => e.file);
  let detail = "";
  if (sub) {
    const p = sub.payload || {};
    const ficha = formPayloadToFicha(p);
    const parq = parqSummaryAdmin(ficha.draft);
    const alerts = anamnesisAlertsAdmin(ficha.draft);
    const dup = formDuplicatePending(formSubmissions(), sub);
    const linkEntry = entries.find((e) =>
      String(e.gestId) === String(state.formLinkGestId)) || null;
    const depara = linkEntry ? formDePara(p, linkEntry.file) : null;
    const photos = FORM_PHOTO_KINDS.filter((k) => p.photos?.[k]);
    detail = `<section class="card" aria-label="Formulário de ${esc(ficha.cadastro.name)}">
      <h2>${esc(ficha.cadastro.name || "Sem nome")}</h2>
      <p class="small muted">Enviado em ${esc(adminFmtDay(sub.submitted_at))} ·
        ${esc(ficha.cadastro.modality || "modalidade não registrada")} ·
        WhatsApp ${esc(ficha.cadastro.whatsapp || "não registrado — confirmar")}</p>
      ${dup ? `<div class="file-alert" role="alert">Já existe outro formulário
        pendente deste WhatsApp — confira antes de aprovar para não duplicar a ficha.</div>` : ""}
      <div class="file-alert ${parq.level === "alert" ? "error" : ""}" role="note">${esc(parq.text)}</div>
      ${alerts.map((t) => `<div class="file-alert" role="note">${esc(t)}</div>`).join("")}
      <dl class="assess-kv">
        <div><dt>Objetivo</dt><dd>${esc(formShow(ficha.cadastro.objective))}</dd></div>
        <div><dt>Frequência</dt><dd>${esc(formShow(ficha.cadastro.weekly_frequency))}x/semana</dd></div>
        <div><dt>Nascimento</dt><dd>${esc(formShow(ficha.cadastro.birth_date))}</dd></div>
        <div><dt>E-mail</dt><dd>${esc(formShow(ficha.cadastro.email))}</dd></div>
        <div><dt>Onde treina</dt><dd>${esc(formShow(ficha.profile.rotina.where))}</dd></div>
        <div><dt>Equipamentos</dt><dd>${esc(formShow(ficha.profile.rotina.equipment))}</dd></div>
        <div><dt>Experiência</dt><dd>${esc(formShow(ficha.profile.rotina.experience))}</dd></div>
        <div><dt>Medicação</dt><dd>${esc(formShow(ficha.draft.medication))}</dd></div>
        <div><dt>Observações</dt><dd>${esc(formShow(ficha.draft.observations))}</dd></div>
      </dl>
      ${photos.length ? `<h3>Fotos posturais</h3><div class="grid two">
        ${photos.map((k) => `<figure><img src="${esc(p.photos[k])}" alt="Foto ${k}"
          style="width:100%;border-radius:12px"><figcaption class="small muted">${k}</figcaption></figure>`).join("")}
        </div>` : `<p class="small muted">Sem fotos posturais neste envio — não registrado, confirmar.</p>`}
      <h3>Aprovar como aluno novo</h3>
      <p class="small muted">Cria a ficha (cadastro + anamnese + fotos) e gera o
        código do Treino TE automaticamente. Mensalidade/vencimento ficam em
        branco para você preencher.</p>
      <button type="button" class="btn red" data-action="form-approve-new">
        Aprovar como aluno novo e gerar código</button>
      <h3>Ou vincular a aluno existente</h3>
      <label for="form-link-student">Aluno</label>
      <select id="form-link-student">
        <option value="">Escolha o aluno…</option>
        ${entries.map((e) => `<option value="${esc(e.gestId)}"
          ${String(state.formLinkGestId) === String(e.gestId) ? "selected" : ""}>${esc(e.name)}</option>`).join("")}
      </select>
      ${depara ? (depara.rows.length ? `
        <p class="small muted">De → para: só os campos vazios vêm marcados.
          Divergência só entra se você marcar.</p>
        ${depara.rows.map((r) => `<label class="row" style="gap:8px;align-items:flex-start">
          <input type="checkbox" data-form-check="${esc(r.key)}"
            ${(state.formChecked ? state.formChecked[r.key] : r.checked) ? "checked" : ""}>
          <span><strong>${esc(r.label)}</strong><br>
          <span class="small muted">Atual: ${esc(formShow(r.from))}</span><br>
          <span class="small">Formulário: ${esc(formShow(r.to))}</span></span></label>`).join("")}
        <button type="button" class="btn red" data-action="form-approve-link">
          Vincular campos marcados a ${esc(linkEntry.name)}</button>`
        : `<p class="small muted">Nenhum campo novo ou diferente para ${esc(linkEntry.name)}.</p>`) : ""}
      <h3>Descartar</h3>
      <button type="button" class="btn ghost" data-action="form-discard">
        Descartar formulário</button>
    </section>`;
  }
  return `
  ${state.formError ? `<div class="file-alert error" role="alert">${esc(state.formError)}</div>` : ""}
  ${state.formNotice ? `<div class="file-alert ${state.formNotice.kind === "error" ? "error" : ""}"
    role="status">${esc(state.formNotice.text)}</div>` : ""}
  <section class="card" aria-label="Link do formulário">
    <h2>Link do formulário (sem código)</h2>
    <p class="small muted">Mande este link no WhatsApp: a pessoa abre e preenche
      direto, sem código nem senha. O envio cai aqui nos pendentes para você
      aprovar. Formulário não aprovado apaga em 90 dias.</p>
    <div class="codebox">${esc(FORM_PUBLIC_LINK)}</div>
    <button type="button" class="btn red small" data-action="form-copy-link"
      style="margin-top:10px">Copiar link</button>
    <p class="small muted">
      <button type="button" class="btn ghost small" data-action="form-cleanup">
      Limpar vencidos agora</button></p>
  </section>
  <section class="card" aria-label="Formulários pendentes">
    <h2>Formulários pendentes (${pending.length})</h2>
    ${pending.length ? pending.map((s) => {
      const c = s.payload?.cadastro || {};
      const parqYes = (s.payload?.parq || []).filter((a) => a === true).length;
      return `<button type="button" class="list-item ${state.selectedSubmissionId === s.id ? "active" : ""}"
        data-action="form-select" data-id="${esc(s.id)}">
        <strong>${esc(c.name || "Sem nome")}</strong>
        <span class="list-item-badges">
          ${parqYes ? `<span class="badge red">PAR-Q ⚠ ${parqYes} SIM</span>` : ""}
          <span class="badge">${esc(c.modality || "sem modalidade")}</span>
        </span>
        <span class="list-item-meta">Enviado em ${esc(adminFmtDay(s.submitted_at))}</span>
      </button>`;
    }).join("") : `<p class="muted">Nenhum formulário aguardando revisão.</p>`}
  </section>
  ${detail}`;
}
async function formUploadPhotos(sub) {
  const paths = {};
  for (const kind of FORM_PHOTO_KINDS) {
    const dataUrl = sub.payload?.photos?.[kind];
    if (!dataUrl) continue;
    const blob = await (await fetch(dataUrl)).blob();
    const path = `formulario/${sub.id}/${kind}.jpg`;
    const {error} = await sb.storage.from("avaliacao-fotos")
      .upload(path, blob, {contentType: "image/jpeg", upsert: true});
    if (error) throw error;
    paths[kind] = path;
  }
  return paths;
}
async function formApprove(mode) {
  const sub = selectedSubmission();
  if (!sub || !BACKEND) return;
  try {
    const photoPaths = await formUploadPhotos(sub);
    let args;
    if (mode === "novo") {
      const ficha = formPayloadToFicha(sub.payload);
      args = {p_submission_id: sub.id, p_mode: "novo", p_gest_id: null,
        p_cadastro: ficha.cadastro, p_profile: ficha.profile,
        p_anamnesis: ficha.anamnesis, p_photo_paths: photoPaths};
    } else {
      const entry = adminEntries().find((e) =>
        String(e.gestId) === String(state.formLinkGestId));
      if (!entry?.file) return toast("Escolha o aluno para vincular.");
      const {rows} = formDePara(sub.payload, entry.file);
      const checked = rows.filter((r) =>
        state.formChecked ? state.formChecked[r.key] : r.checked).map((r) => r.key);
      const applied = formApplyChoices(sub.payload, entry.file, checked);
      args = {p_submission_id: sub.id, p_mode: "vincular",
        p_gest_id: entry.gestId, p_cadastro: applied.cadastroPatch,
        p_profile: applied.profile, p_anamnesis: applied.anamnesis,
        p_photo_paths: photoPaths};
    }
    const {data, error} = await sb.rpc("admin_approve_form_submission", args);
    if (error) throw error;
    state.selectedSubmissionId = null; state.formChecked = null;
    state.formLinkGestId = null;
    await loadAdminData();
    state.formNotice = {kind: "ok", text: mode === "novo"
      ? `Ficha criada. Código do Treino TE do aluno: ${data.access_code} — entregue ao aluno; ele fica visível no painel em “Ver código de acesso do aluno”.`
      : "Formulário vinculado: só os campos marcados entraram na ficha."};
    render();
  } catch (e) {
    state.formNotice = {kind: "error",
      text: `Não foi possível aprovar: ${e.message || "tente de novo."}`};
    render();
  }
}
async function formDiscard() {
  const sub = selectedSubmission();
  if (!sub || !BACKEND) return;
  const {error} = await sb.rpc("admin_discard_form_submission",
    {p_id: sub.id, p_reason: "descartado no painel"});
  if (error) {
    state.formNotice = {kind: "error", text: `Não foi possível descartar: ${error.message}`};
  } else {
    state.selectedSubmissionId = null;
    await loadAdminData();
    state.formNotice = {kind: "ok", text: "Formulário descartado (apaga em 90 dias)." };
  }
  render();
}
async function formCleanup() {
  if (!BACKEND) return;
  const {data, error} = await sb.rpc("admin_cleanup_expired_form_submissions");
  state.formNotice = error
    ? {kind: "error", text: `Limpeza não rodou: ${error.message}`}
    : {kind: "ok", text: `Limpeza feita: ${data ?? 0} formulário(s) vencido(s) apagado(s).`};
  await loadAdminData();
  render();
}

function renderFinanceiro() {
  const month = state.finMonth || (state.finMonth = finMonthOf());
  const charges = finMonthCharges();
  const visible = charges.filter((c) =>
    state.finFilter === "todas" || finChargeStatus(c) === state.finFilter ||
    (state.finFilter === "aberto" && finChargeStatus(c) === "parcial"));
  const totals = finTotals(charges);
  const files = state.adminData.studentFiles || [];
  const missing = finMissingMonthly(files, finCharges(), month);
  const noFee = finNoFeeStudents(files);
  const packageStudents = finPackageStudents(files);
  const activeFiles = files.filter((f) => f.active);
  const packages = finCharges().filter((c) => c.kind === "pacote" &&
    finPackageBalance(c) > 0);
  const viewTabs = `<div class="tabs" role="tablist" aria-label="Visão do financeiro">
      ${[["mes", "Mês"], ["relatorio", "Relatório"]].map(([id, label]) =>
        `<button type="button" role="tab" aria-selected="${state.finView === id}"
          class="tab ${state.finView === id ? "active" : ""}"
          data-action="fin-view" data-view="${id}">${label}</button>`).join("")}
    </div>`;
  if (state.finView === "relatorio") {
    return `<section class="card" aria-label="Financeiro — relatório de entradas">
      <h2>Financeiro</h2>
      ${viewTabs}
      ${state.adminData.monthlyChargesError ? `<div class="file-alert error" role="alert">${esc(state.adminData.monthlyChargesError)}</div>` : ""}
      ${renderFinReport()}
    </section>`;
  }
  return `<section class="card" aria-label="Financeiro">
    <div class="row spread"><h2>Financeiro</h2>
      <div class="row" style="gap:8px;align-items:center">
        <button type="button" class="btn ghost small" data-action="fin-month" data-delta="-1" ${month <= FIN_FIRST_MONTH ? "disabled" : ""}>‹</button>
        <strong style="text-transform:capitalize">${finMonthLabel(month)}</strong>
        <button type="button" class="btn ghost small" data-action="fin-month" data-delta="1">›</button>
      </div></div>
    ${viewTabs}
    ${state.finNotice ? `<p class="file-notice ${state.finNotice.kind === "error" ? "error" : "ok"}" role="status">${esc(state.finNotice.text)}</p>` : ""}
    ${state.adminData.monthlyChargesError ? `<div class="file-alert error" role="alert">${esc(state.adminData.monthlyChargesError)}</div>` : ""}
    <div class="fin-totals">
      <div><span>A receber</span><strong>R$ ${fmtMoneyBR(totals.total)}</strong></div>
      <div class="ok"><span>Recebido</span><strong>R$ ${fmtMoneyBR(totals.recebido)}</strong></div>
      <div class="open"><span>Em aberto</span><strong>R$ ${fmtMoneyBR(totals.aberto)}</strong></div>
      <div><span>Pagas</span><strong>${totals.pagas}/${totals.count}</strong></div>
    </div>
    <p class="small muted">Toque na caixinha para marcar pago (verde) ou voltar para em aberto
    (vermelho). Pagamento parcial: em Editar, informe quanto já foi pago.</p>
    ${missing.length ? `<div class="file-alert">Faltam gerar ${missing.length} mensalidade(s) de
      ${finMonthLabel(month)} a partir das fichas.
      <button type="button" class="btn red small" data-action="fin-generate">Gerar cobranças do mês</button></div>` : ""}
    ${packageStudents.length ? `<p class="small muted">Aluno de pacote — sem mensalidade
      (não gera cobrança mensal; lance o pacote abaixo):
      ${packageStudents.map((f) => esc(f.name)).join(", ")}.</p>` : ""}
    ${noFee.length ? `<p class="small muted">Ativos sem mensalidade na ficha (sem cobrança gerada —
      preencha na ficha ou lance pacote/avulsa): ${noFee.map((f) => esc(f.name)).join(", ")}.</p>` : ""}
    <div class="tabs" role="tablist" aria-label="Filtro do financeiro">
      ${[["todas", "Todas"], ["aberto", "Em aberto"], ["pago", "Pagas"]].map(([id, label]) =>
        `<button type="button" role="tab" aria-selected="${state.finFilter === id}"
          class="tab ${state.finFilter === id ? "active" : ""}"
          data-action="fin-filter" data-filter="${id}">${label}</button>`).join("")}
    </div>
    ${visible.length ? visible.map(renderChargeRow).join("")
      : `<p class="muted">Nenhuma cobrança em ${finMonthLabel(month)}${charges.length ? " neste filtro" : ""}.</p>`}
    ${packages.length ? `<h3>Pacotes com saldo</h3>
      ${packages.map((c) => `<div class="small"><strong>${esc(c.student_name)}</strong> —
        saldo ${finPackageBalance(c)} de ${c.sessions_total} aulas
        ${c.valid_until ? `· validade ${adminFmtDay(String(c.valid_until).slice(0, 10))}` : ""}
        · ${finChargeStatus(c) === "pago" ? "pago" : "em aberto"}</div>`).join("")}` : ""}
    <h3>Novo pacote ou cobrança avulsa</h3>
    <div class="fin-presets" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
      ${FIN_PACKAGE_PRESETS.map((p) => `<button type="button" class="btn light small" data-action="fin-preset" data-sessions="${p.sessions}">${p.label}</button>`).join("")}
    </div>
    <div class="grid two">
      <div><label for="fin-new-student">Aluno</label>
        <select id="fin-new-student">${activeFiles.map((f) =>
          `<option value="${f.gest_id}">${esc(f.name)}</option>`).join("")}</select></div>
      <div><label for="fin-new-kind">Tipo</label>
        <select id="fin-new-kind">
          <option value="pacote">Pacote de aulas</option>
          <option value="avulsa">Cobrança avulsa</option>
        </select></div>
      <div><label for="fin-new-amount">Valor (R$) — varia por aluno</label>
        <input id="fin-new-amount" inputmode="decimal" placeholder="Ex.: 900,00"></div>
      <div><label for="fin-new-sessions">Aulas do pacote</label>
        <input id="fin-new-sessions" inputmode="numeric" placeholder="Ex.: 10"></div>
      <div><label for="fin-new-starts">Data da venda / início do pacote</label>
        <input id="fin-new-starts" type="date" value="${new Date().toISOString().slice(0, 10)}"></div>
      <div><label for="fin-new-valid">Validade do pacote (opcional)</label>
        <input id="fin-new-valid" type="date"></div>
      <div><label for="fin-new-desc">Descrição</label>
        <input id="fin-new-desc" placeholder="Ex.: Pacote 10 aulas"></div>
    </div>
    <button type="button" class="btn red" data-action="fin-create" style="margin-top:10px">Lançar pacote/cobrança</button>
    <p class="small muted">O pacote entra como entrada do aluno no mês da data da venda, mesmo que estejas vendo outro mês; dois pacotes no mesmo mês somam. Renovação é um lançamento novo (o anterior fica no histórico com o saldo dele).</p>
  </section>`;
}


/* Monitoramento por aluno com os dados já carregados no painel
   (volume exato, carga interna, recuperação, selo de atenção). */
function monitoringForEntry(entry) {
  if (!entry?.studentId || !state.adminData) return null;
  const sessions = (state.adminData.sessions || [])
    .filter(x => String(x.student_id) === String(entry.studentId));
  const ids = new Set(sessions.map(x => x.id));
  return computeMonitoring({
    sessions,
    setLogs: (state.adminData.setLogs || [])
      .filter(l => ids.has(l.session_id)),
    checkins: (state.adminData.recoveryCheckins || [])
      .filter(c => String(c.student_id) === String(entry.studentId))
  });
}
function fmtTonnes(kg) {
  return kg >= 1000
    ? `${(kg / 1000).toLocaleString("pt-BR", {maximumFractionDigits: 1})} t`
    : `${kg.toLocaleString("pt-BR")} kg`;
}
function renderMonitoringTab(entry) {
  const m = monitoringForEntry(entry);
  if (!m) {
    return `<section aria-label="Monitoramento"><h3>Monitoramento</h3>
      <p class="muted">Sem acesso ao app ainda — o monitoramento nasce das
      sessões registradas pelo aluno no Treino TE.</p></section>`;
  }
  const maxInternal = Math.max(1, ...m.weeks.map(w => w.internalLoad));
  const weekLabel = (monday) => {
    const [y, mo, d] = monday.split("-");
    return `${d}/${mo}`;
  };
  const bars = m.weeks.map(w => `<div class="mon-bar-col">
      <span class="mon-bar-value">${w.internalLoad || "—"}</span>
      <div class="mon-bar-track"><div class="mon-bar ${w.monday === m.currentMonday ? "current" : ""}"
        style="height:${Math.round(w.internalLoad / maxInternal * 100)}%"></div></div>
      <span class="mon-bar-label">sem ${weekLabel(w.monday)}</span>
      <span class="small muted">${fmtTonnes(w.volumeKg)}</span>
    </div>`).join("");
  const history = [...(state.adminData.recoveryCheckins || [])]
    .filter(c => String(c.student_id) === String(entry.studentId))
    .sort((a, b) => String(b.week_start).localeCompare(String(a.week_start)))
    .slice(0, 8);
  return `<section aria-label="Monitoramento de carga e recuperação">
    <h3>Monitoramento</h3>
    <p class="small muted">Volume de carga (reps reais × kg), carga interna
    (PSE da sessão × duração, em UA) e recuperação do check-in semanal.
    Indicadores para a tua decisão — nunca diagnóstico, nada muda sozinho.</p>
    ${m.attention ? `<div class="file-alert mon-attention" role="alert">
      ⚠ <strong>Atenção:</strong> ${esc(m.attentionReason)}</div>` : ""}
    <div class="grid three mon-cards">
      <div class="card"><strong>Volume da semana</strong>
        <div class="clock">${fmtTonnes(m.current.volumeKg)}</div>
        <span class="small muted">${m.current.setsWithReps}/${m.current.setsTotal} séries com reps reais</span></div>
      <div class="card"><strong>Carga interna da semana</strong>
        <div class="clock">${m.current.internalLoad} UA</div>
        <span class="small muted">${m.loadJumpPct === null ? "sem semana anterior comparável"
          : `${m.loadJumpPct >= 0 ? "+" : ""}${m.loadJumpPct}% vs semana anterior`}</span></div>
      <div class="card"><strong>Recuperação</strong>
        <div class="clock">${m.latestRecoveryIndex === null ? "—" : `${String(m.latestRecoveryIndex).replace(".", ",")}/10`}</div>
        <span class="small muted">${m.latestCheckin
          ? `check-in da semana de ${weekLabel(m.latestCheckin.week_start)}`
          : "sem check-in recente"}</span></div>
    </div>
    <h4>Carga interna — últimas 4 semanas (UA) e volume abaixo</h4>
    <div class="mon-chart" role="img" aria-label="Gráfico de carga interna das últimas 4 semanas">${bars}</div>
    <h4>Check-ins de recuperação</h4>
    ${history.length ? `<div class="table-wrap"><table>
      <thead><tr><th>Semana</th><th>Energia</th><th>Sono</th><th>Dor</th>
      <th>Estresse</th><th>Humor</th><th>Índice</th><th>Comentário</th></tr></thead>
      <tbody>${history.map(c => `<tr><td>${weekLabel(c.week_start)}</td>
        <td>${c.energy}</td><td>${c.sleep}</td><td>${c.soreness}</td>
        <td>${c.stress}</td><td>${c.mood}</td>
        <td>${String(monRecoveryIndex(c) ?? "—").replace(".", ",")}</td>
        <td>${esc(c.comment || "")}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="muted small">Nenhum check-in ainda. O aluno responde na home do app, 1x por semana, valendo +30 pontos.</p>`}
  </section>`;
}


/* ---------- Prescrever no painel (sem IA, custo zero) ----------
   Mesmo editor de cards do GEST_TE dentro do painel Treino TE:
   arrastar para mover, ⇄ Trocar por equivalentes, editar dose e
   "Aprovar e salvar". Nada muda para o aluno antes de aprovar:
   o rascunho vive só nesta tela e pode ser descartado. */
function prescLastLoads(studentId) {
  const d = state.adminData;
  const ownSessions = new Set((d.sessions || [])
    .filter((s) => s.student_id === studentId).map((s) => s.id));
  const weExercise = Object.fromEntries((d.workoutExercises || [])
    .map((we) => [we.id, we.exercise_id]));
  return teLastLoadByExercise(
    (d.setLogs || []).filter((l) => ownSessions.has(l.session_id)),
    weExercise);
}
function prescBuildDraft(studentId, workoutId) {
  const d = state.adminData;
  const lastLoads = prescLastLoads(studentId);
  const items = (d.workoutExercises || [])
    .filter((we) => we.workout_id === workoutId)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
    .map((we) => {
      const last = num(lastLoads[we.exercise_id]);
      const load = teInitialLoadKg({prescribed_load_kg: we.prescribed_load_kg,
        last_load_kg: last});
      return {key: we.id, weId: we.id, exercise_id: we.exercise_id,
        sets: we.sets, reps: we.reps, load, lastLoad: last,
        rest_seconds: we.rest_seconds, notes: we.notes || "",
        biset_group: we.biset_group ?? ""};
    });
  /* Rascunho já normalizado: grupos renumerados, descanso só no
     último exercício de cada bloco (dados antigos podem ter descanso
     nos demais; aprovar grava o formato novo). */
  return {studentId, workoutId, items: tePrescNormalizeGroups(items),
    dirty: false, notice: ""};
}
function prescEnsureDraft() {
  const d = state.adminData;
  const students = (d.students || []).filter((s) => s.active !== false);
  if (!students.length) return null;
  if (!students.some((s) => s.id === state.prescStudentId))
    state.prescStudentId = state.selectedStudentId &&
      students.some((s) => s.id === state.selectedStudentId)
      ? state.selectedStudentId : students[0].id;
  const workouts = (d.workouts || [])
    .filter((w) => w.student_id === state.prescStudentId)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  if (!workouts.some((w) => w.id === state.prescWorkoutId))
    state.prescWorkoutId = workouts[0]?.id || null;
  if (!state.prescWorkoutId) { state.prescDraft = null; return null; }
  if (!state.prescDraft ||
      state.prescDraft.studentId !== state.prescStudentId ||
      state.prescDraft.workoutId !== state.prescWorkoutId)
    state.prescDraft = prescBuildDraft(state.prescStudentId,
      state.prescWorkoutId);
  return state.prescDraft;
}
function prescExercise(id) {
  return (state.adminData.exercises || []).find((e) => e.id === id) || {};
}
/* group = {label, size, position, restSeconds, isLast} quando o
   exercício está num bloco: sem descanso entre eles, descanso único
   do bloco na linha do último. */
function prescDoseLine(it, group = null) {
  const load = String(it.load ?? "").trim() === ""
    ? "carga em branco" : `${esc(it.load)} kg`;
  const rir = /RIR[^0-9]*([0-9][0-9–-]*)/i.exec(it.notes || "")?.[1];
  const rest = group
    ? (group.isLast ? `descanso do bloco ${esc(it.rest_seconds)}s`
      : "sem descanso")
    : `descanso ${esc(it.rest_seconds)}s`;
  return `${esc(it.sets)} × ${esc(it.reps)} • ${rest}` +
    ` • ${load}${rir ? ` • RIR ${esc(rir)}` : ""}`;
}
function prescGroupInfoFor(items, index) {
  const {unit} = tePrescUnitAt(items, index);
  if (!unit || unit.type !== "group") return null;
  const position = index - unit.start + 1;
  return {label: unit.label, size: unit.size, position,
    restSeconds: unit.restSeconds, isLast: position === unit.size};
}
/* Tab entre campos da dose (02/01/2027): digitar/Tab só atualiza o
   rascunho e a linha da dose no lugar, sem render() — recriar a tela
   destruía o campo seguinte e o foco se perdia. Salvar no banco só
   no "Aprovar e salvar" (prescApprove). */
function prescSyncDoseUi(it) {
  const card = document.querySelector(
    `[data-presc-card="${CSS.escape(String(it.key))}"]`);
  const dose = card?.querySelector(".presc-dose");
  if (dose) {
    const items = state.prescDraft?.items || [];
    const index = items.findIndex((x) => x.key === it.key);
    dose.innerHTML = prescDoseLine(it,
      index >= 0 ? prescGroupInfoFor(items, index) : null);
  }
  const status = document.querySelector(".presc-dirty-status");
  if (status) status.textContent =
    "Rascunho com alterações — aluno ainda não vê.";
  const discard = document.querySelector('[data-action="presc-discard"]');
  if (discard) discard.disabled = false;
}
function prescSwapListHtml(it) {
  const d = state.adminData;
  const current = prescExercise(it.exercise_id);
  const searching = String(state.prescSwapSearch || "").trim() !== "";
  const list = searching
    ? tePrescSearch(d.exercises, state.prescSwapSearch)
      .filter((e) => e.id !== it.exercise_id)
    : tePrescEquivalents(d.exercises, current);
  if (!list.length)
    return `<p class="small muted">${searching
      ? "Nenhum exercício com esse nome." :
      "Sem equivalentes no mesmo grupamento — busque outro pelo nome."}</p>`;
  return list.map((e) => `<div class="library-row">${exerciseThumb(e)}
    <div class="ex-head-main"><strong>${esc(e.name)}</strong>
    <span class="small muted">${esc(e.muscle_group)}${e.gif_url ? "" : " · sem GIF"}</span></div>
    <button type="button" class="btn ghost small" data-action="presc-swap-pick"
      data-key="${esc(it.key)}" data-id="${e.id}">Usar este</button></div>`).join("");
}
function prescAddListHtml() {
  const list = tePrescSearch(state.adminData.exercises,
    state.prescAddSearch, 30);
  if (!list.length)
    return `<p class="small muted">Nenhum exercício com esse nome.</p>`;
  return list.map((e) => `<div class="library-row">${exerciseThumb(e)}
    <div class="ex-head-main"><strong>${esc(e.name)}</strong>
    <span class="small muted">${esc(e.muscle_group)}${e.gif_url ? "" : " · sem GIF"}</span></div>
    <button type="button" class="btn ghost small" data-action="presc-add"
      data-id="${e.id}">Adicionar</button></div>`).join("");
}
function prescGroupAddListHtml(groupKey) {
  const list = tePrescSearch(state.adminData.exercises,
    state.prescGroupAddSearch, 30);
  if (!list.length)
    return `<p class="small muted">Nenhum exercício com esse nome.</p>`;
  return list.map((e) => `<div class="library-row">${exerciseThumb(e)}
    <div class="ex-head-main"><strong>${esc(e.name)}</strong>
    <span class="small muted">${esc(e.muscle_group)}${e.gif_url ? "" : " · sem GIF"}</span></div>
    <button type="button" class="btn ghost small" data-action="presc-add-to-group"
      data-group-key="${esc(groupKey)}" data-id="${e.id}">Adicionar ao grupo</button></div>`).join("");
}
/* Card de um exercício no Prescrever. ctx: {unit, unitIndex, units,
   position} — avulso arrasta/move como unidade; subcard de grupo
   reordena só dentro do bloco (↑/↓) e pode sair do grupo. */
function prescCardHtml(it, i, ctx) {
  const ex = prescExercise(it.exercise_id);
  const editing = state.prescEditingKey === it.key;
  const swapping = state.prescSwapKey === it.key;
  const inGroup = ctx.unit.type === "group";
  const group = inGroup ? prescGroupInfoFor(state.prescDraft.items, i) : null;
  const nextUnit = ctx.units[ctx.unitIndex + 1];
  const moveUpDisabled = inGroup ? ctx.position === 1 : ctx.unitIndex === 0;
  const moveDownDisabled = inGroup
    ? ctx.position === ctx.unit.size
    : ctx.unitIndex === ctx.units.length - 1;
  return `<article class="presc-card ${inGroup ? "presc-subcard" : ""}" data-presc-card="${esc(it.key)}">
    <div class="presc-card-head">
      ${inGroup
        ? `<span class="presc-subnum" aria-label="${group.label} ${group.position} de ${group.size}">${group.position}</span>`
        : `<button type="button" class="presc-handle" data-presc-drag="${esc(it.key)}"
            aria-label="Arrastar para mover ${esc(ex.name || "exercício")}" title="Segure e arraste para mover">⋮⋮</button>`}
      ${exerciseThumb(ex)}
      <div class="ex-head-main">
        <strong>${i + 1}. ${esc(ex.name || "Exercício removido")}</strong>
        <span class="badge">${esc(ex.muscle_group || "")}</span>
        ${inGroup ? `<span class="badge red">${group.label} ${group.position} de ${group.size}</span>` : ""}
        <span class="small muted presc-dose">${prescDoseLine(it, group)}</span>
        ${num(it.lastLoad) !== null && String(it.load ?? "").trim() === ""
          ? `<span class="small muted">última carga: ${esc(it.lastLoad)} kg</span>` : ""}
      </div>
      <span class="presc-move">
        <button type="button" class="btn ghost small" data-action="presc-move"
          data-key="${esc(it.key)}" data-dir="-1" ${moveUpDisabled ? "disabled" : ""}
          aria-label="${inGroup ? "Mover dentro do grupo para cima" : "Mover para cima"}">↑</button>
        <button type="button" class="btn ghost small" data-action="presc-move"
          data-key="${esc(it.key)}" data-dir="1" ${moveDownDisabled ? "disabled" : ""}
          aria-label="${inGroup ? "Mover dentro do grupo para baixo" : "Mover para baixo"}">↓</button>
      </span>
    </div>
    <div class="row presc-card-actions">
      <button type="button" class="btn light small" data-action="presc-swap"
        data-key="${esc(it.key)}" aria-expanded="${swapping}">⇄ Trocar</button>
      <button type="button" class="btn ghost small" data-action="presc-edit"
        data-key="${esc(it.key)}" aria-expanded="${editing}">Editar dose</button>
      ${inGroup
        ? `<button type="button" class="btn ghost small" data-action="presc-leave-group"
            data-key="${esc(it.key)}" title="Sai do grupo e fica logo depois do bloco">Tirar do grupo</button>`
        : nextUnit
          ? `<button type="button" class="btn ghost small" data-action="presc-group-next"
              data-key="${esc(it.key)}">${nextUnit.type === "group"
                ? "⛓ Entrar no grupo abaixo" : "⛓ Agrupar com o próximo"}</button>`
          : ""}
      <button type="button" class="btn ghost small" data-action="presc-remove"
        data-key="${esc(it.key)}">Remover</button>
      ${ex.video_url ? videoButton(ex) : ""}
    </div>
    ${editing ? `<div class="inline-fields presc-dose-fields">
      <div><label>Séries</label><input type="number" min="1" max="20"
        data-presc-field="sets" data-key="${esc(it.key)}" value="${esc(it.sets)}"></div>
      <div><label>Reps</label><input data-presc-field="reps"
        data-key="${esc(it.key)}" value="${esc(it.reps)}"></div>
      <div><label>Carga kg</label><input type="number" step="0.5" min="0"
        data-presc-field="load" data-key="${esc(it.key)}"
        value="${esc(it.load ?? "")}" placeholder="em branco"></div>
      ${inGroup ? "" : `<div><label>Descanso s</label><input type="number" min="0" step="5"
        data-presc-field="rest_seconds" data-key="${esc(it.key)}" value="${esc(it.rest_seconds)}"></div>`}
      <div><label>Observações / PSE e RIR alvo</label><input
        data-presc-field="notes" data-key="${esc(it.key)}"
        value="${esc(it.notes || "")}" placeholder="Ex.: RIR alvo 2"></div>
    </div>
    <p class="small muted">Carga em branco até você ou o aluno preencherem;
    exercício que continua mantém a última carga.${inGroup
      ? " Sem descanso entre os exercícios do grupo: o descanso único fica no rodapé do bloco."
      : " Para bi-set, tri-set ou grupo, use “Agrupar com o próximo”."}</p>` : ""}
    ${swapping ? `<div class="presc-swap-panel">
      <label>Equivalentes de ${esc(ex.muscle_group || "")} — dose, posição${inGroup ? " e grupo" : ""} mantidos</label>
      <input id="presc-swap-search" type="search" autocomplete="off"
        placeholder="Buscar outro pelo nome…" value="${esc(state.prescSwapSearch)}">
      <div id="presc-swap-list" class="library-list">${prescSwapListHtml(it)}</div>
    </div>` : ""}
  </article>`;
}
/* Unidade do Prescrever: card avulso ou bloco unido de grupo (borda
   vermelha TE, selo BI-SET/TRI-SET/GRUPO, subcards numerados,
   descanso único editável no rodapé, gravado no último exercício). */
function prescUnitHtml(unit, unitIndex, units) {
  if (unit.type === "single") {
    const it = unit.items[0];
    return `<div class="presc-unit" data-presc-unit="${esc(it.key)}">${
      prescCardHtml(it, unit.start, {unit, unitIndex, units, position: 1})}</div>`;
  }
  const first = unit.items[0];
  const last = unit.items[unit.size - 1];
  const nextUnit = units[unitIndex + 1];
  const adding = state.prescGroupAddKey === first.key;
  const sequence = unit.items.map((_, k) => k + 1).join(" → ");
  return `<section class="presc-unit presc-group" data-presc-unit="${esc(first.key)}"
      aria-label="${unit.label} com ${unit.size} exercícios, sem descanso entre eles">
    <div class="presc-group-head">
      <button type="button" class="presc-handle" data-presc-drag="${esc(first.key)}"
        aria-label="Arrastar o bloco inteiro (${unit.label})" title="Segure e arraste para mover o bloco inteiro">⋮⋮</button>
      <span class="badge red presc-group-badge">${unit.label}</span>
      <span class="presc-group-seq">${sequence}</span>
      <span class="small muted">sem descanso entre eles</span>
      <span class="presc-move presc-group-move">
        <button type="button" class="btn ghost small" data-action="presc-move-unit"
          data-key="${esc(first.key)}" data-dir="-1" ${unitIndex === 0 ? "disabled" : ""}
          aria-label="Mover o bloco para cima">↑</button>
        <button type="button" class="btn ghost small" data-action="presc-move-unit"
          data-key="${esc(first.key)}" data-dir="1" ${unitIndex === units.length - 1 ? "disabled" : ""}
          aria-label="Mover o bloco para baixo">↓</button>
      </span>
    </div>
    <div class="presc-group-items">
      ${unit.items.map((it, k) => `
        ${k > 0 ? `<div class="presc-group-next" aria-hidden="true">↓ sem descanso</div>` : ""}
        ${prescCardHtml(it, unit.start + k,
          {unit, unitIndex, units, position: k + 1})}`).join("")}
    </div>
    <div class="presc-group-foot">
      <div class="presc-group-rest">
        <label for="presc-block-rest-${esc(last.key)}">Descanso do bloco (s)</label>
        <input id="presc-block-rest-${esc(last.key)}" type="number" min="0" step="5"
          data-presc-block-rest data-key="${esc(last.key)}" value="${esc(last.rest_seconds)}">
        <span class="small muted">só ao fim do bloco, depois do último exercício</span>
      </div>
      <div class="row presc-card-actions">
        <button type="button" class="btn light small" data-action="presc-group-add-toggle"
          data-key="${esc(first.key)}" aria-expanded="${adding}">＋ Adicionar exercício ao grupo</button>
        ${nextUnit ? `<button type="button" class="btn ghost small" data-action="presc-group-next"
          data-key="${esc(first.key)}">${nextUnit.type === "group"
            ? "⛓ Juntar com o grupo abaixo" : "⛓ Adicionar o próximo ao grupo"}</button>` : ""}
        <button type="button" class="btn ghost small" data-action="presc-ungroup"
          data-key="${esc(first.key)}">Desagrupar</button>
      </div>
      ${adding ? `<div class="presc-swap-panel">
        <label>Adicionar ao ${unit.label} — entra no fim do bloco, sem descanso antes dele</label>
        <input id="presc-group-add-search" type="search" autocomplete="off"
          placeholder="Buscar exercício pelo nome ou grupamento…"
          value="${esc(state.prescGroupAddSearch)}">
        <div id="presc-group-add-list" class="library-list">${prescGroupAddListHtml(first.key)}</div>
      </div>` : ""}
    </div>
  </section>`;
}
function renderPrescrever() {
  const d = state.adminData;
  const students = (d.students || []).filter((s) => s.active !== false)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), "pt-BR"));
  if (!students.length)
    return `<section class="card"><h2>Prescrever</h2>
      <p class="muted">Nenhum aluno com acesso ao app ainda. Crie o acesso
      na aba Alunos ou sincronize do GEST_TE.</p></section>`;
  const draft = prescEnsureDraft();
  const workouts = (d.workouts || [])
    .filter((w) => w.student_id === state.prescStudentId)
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  const workout = workouts.find((w) => w.id === state.prescWorkoutId);
  const student = students.find((s) => s.id === state.prescStudentId);
  return `
  <section class="card presc" aria-label="Prescrever treino">
    <div class="row spread"><h2>Prescrever</h2>
      <span class="badge">sem IA · custo zero</span></div>
    <p class="small muted">Editor de cards igual ao GEST_TE: arraste pela
    alça ⋮⋮ para mover (o bloco de grupo move inteiro), ⇄ Trocar mostra
    equivalentes já ali, “Agrupar com o próximo” monta bi-set/tri-set/grupo
    sem descanso entre eles, e nada muda para o aluno antes de
    <strong>Aprovar e salvar</strong>.</p>
    <div class="grid two">
      <div><label for="presc-student">Aluno</label>
        <select id="presc-student">${students.map((s) =>
          `<option value="${s.id}" ${s.id === state.prescStudentId ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></div>
      <div><label for="presc-workout">Treino</label>
        <select id="presc-workout" ${workouts.length ? "" : "disabled"}>${workouts.map((w) =>
          `<option value="${w.id}" ${w.id === state.prescWorkoutId ? "selected" : ""}>${esc(w.name)}${w.microcycle_name ? ` — ${esc(w.microcycle_name)}` : ""}</option>`).join("")}</select></div>
    </div>
    ${workout ? `<p class="small muted">${esc(student?.name || "")} · ${esc(workout.name)}${workout.objective ? ` · ${esc(workout.objective)}` : ""}${workout.microcycle_name ? ` · ${esc(workout.microcycle_name)}` : ""}</p>`
      : `<p class="muted">Este aluno ainda não tem treino no app.</p>
         <button type="button" class="btn red" data-action="presc-create-workout">Criar primeiro treino</button>`}
    ${draft?.notice ? `<p class="small" role="status">${esc(draft.notice)}</p>` : ""}
    ${draft ? `
    <div class="presc-list" id="presc-list">
      ${(() => { const units = teExerciseBlocks(draft.items);
        return units.map((unit, ui) => prescUnitHtml(unit, ui, units)).join("") ||
          `<p class="muted">Nenhum exercício neste treino ainda — adicione da biblioteca abaixo.</p>`; })()}
    </div>
    <h3>Adicionar da biblioteca</h3>
    <input id="presc-add-search" type="search" autocomplete="off"
      placeholder="Buscar exercício pelo nome ou grupamento…"
      value="${esc(state.prescAddSearch)}">
    <div id="presc-add-list" class="library-list">${prescAddListHtml()}</div>
    <div class="presc-footer">
      <span class="small muted presc-dirty-status">${draft.dirty
        ? "Rascunho com alterações — aluno ainda não vê."
        : "Sem alterações pendentes."}</span>
      <span class="row">
        <button type="button" class="btn ghost small" data-action="presc-discard"
          ${draft.dirty ? "" : "disabled"}>Descartar</button>
        <button type="button" class="btn red" data-action="presc-approve"
          ${state.busy ? "disabled" : ""}>✓ Aprovar e salvar</button>
      </span>
    </div>` : ""}
  </section>`;
}
async function prescApprove() {
  const draft = state.prescDraft;
  if (!draft) return;
  /* Formato gravado: grupos renumerados, descanso único no último
     exercício de cada bloco (demais rest_seconds 0), grupo sozinho
     desfeito. Sem migração: biset_group já existe no banco. */
  draft.items = tePrescNormalizeGroups(draft.items);
  const errors = tePrescValidate(draft.items);
  if (errors.length) { toast(errors[0]); return; }
  const d = state.adminData;
  const keptWeIds = new Set(draft.items.map((it) => it.weId).filter(Boolean));
  const removed = (d.workoutExercises || [])
    .filter((we) => we.workout_id === draft.workoutId && !keptWeIds.has(we.id));
  const loggedWeIds = new Set((d.setLogs || [])
    .map((l) => l.workout_exercise_id));
  const blocked = removed.filter((we) => loggedWeIds.has(we.id));
  if (blocked.length) {
    const names = blocked.map((we) =>
      prescExercise(we.exercise_id).name || "exercício").join(", ");
    toast(`Não dá para excluir ${names}: já tem sessões registradas. ` +
      `Use ⇄ Trocar no card para substituir mantendo o histórico.`);
    return;
  }
  state.busy = true; render();
  try {
    if (BACKEND) {
      for (const [i, it] of draft.items.entries()) {
        const row = tePrescRow(it, draft.workoutId, i);
        if (it.weId) {
          const {error} = await sb.from("workout_exercises")
            .update(row).eq("id", it.weId);
          if (error) throw error;
        } else {
          const {data, error} = await sb.from("workout_exercises")
            .insert({id: uid(), ...row}).select("id").single();
          if (error) throw error;
          it.weId = data.id; it.key = data.id;
        }
      }
      for (const we of removed) {
        const {error} = await sb.from("workout_exercises")
          .delete().eq("id", we.id);
        if (error) throw error;
      }
    } else {
      for (const [i, it] of draft.items.entries()) {
        const row = tePrescRow(it, draft.workoutId, i);
        if (it.weId) {
          const target = demoDb.workoutExercises.find((we) => we.id === it.weId);
          if (target) Object.assign(target, row);
        } else {
          it.weId = uid(); it.key = it.weId;
          demoDb.workoutExercises.push({id: it.weId, ...row});
        }
      }
      demoDb.workoutExercises = demoDb.workoutExercises
        .filter((we) => !removed.some((r) => r.id === we.id));
      saveDemoDb();
    }
    await loadAdminData();
    state.prescDraft = prescBuildDraft(draft.studentId, draft.workoutId);
    state.prescDraft.notice =
      "Treino aprovado e salvo — já vale para o aluno ao entrar novamente.";
    state.prescSwapKey = null; state.prescEditingKey = null;
    state.prescGroupAddKey = null; state.prescGroupAddSearch = "";
    toast("Treino aprovado e salvo.");
  } finally {
    state.busy = false; render();
  }
}

/* Da ficha/aba Treino do aluno direto ao editor Prescrever, já com
   aluno (e treino, quando informado) selecionados. Rascunho sujo de
   outro aluno/treino pede confirmação antes de descartar. */
function openPrescrever(studentId, workoutId = null) {
  if (!studentId) return false;
  const draft = state.prescDraft;
  const changing = draft && (draft.studentId !== studentId ||
    (workoutId && draft.workoutId !== workoutId));
  if (changing && draft.dirty &&
      !confirm("Rascunho do Prescrever com alterações não salvas. Trocar de aluno/treino e descartar?"))
    return false;
  if (changing || !draft) {
    state.prescDraft = null;
    state.prescSwapKey = null; state.prescEditingKey = null;
    state.prescGroupAddKey = null; state.prescGroupAddSearch = "";
  }
  state.prescStudentId = studentId;
  if (workoutId) state.prescWorkoutId = workoutId;
  else if (changing) state.prescWorkoutId = null;
  state.adminArea = "prescrever";
  render();
  requestAnimationFrame(() => {
    document.querySelector(".presc")
      ?.scrollIntoView?.({behavior: "smooth", block: "start"});
  });
  return true;
}

function renderAdmin() {
  if (!adminLoggedIn()) {
    return `
    <section class="hero"><h1>Painel do Tiago</h1>
    <p>Alunos, códigos de acesso, treinos e sessões registradas com cargas, tempos, PSE e comentários.</p></section>
    <section class="card" style="max-width:560px;margin:22px auto">
      <h2>${BACKEND ? "Entrar com e-mail e senha" : "Entrar na demonstração"}</h2>
      ${state.adminNotice ? `<p class="small" role="status">${esc(state.adminNotice)}</p>` : ""}
      ${BACKEND ? `
        <label for="admin-email">E-mail</label><input id="admin-email" type="email" autocomplete="email" value="${esc(state.adminEmail)}">
        <label for="admin-password">Senha</label><input id="admin-password" type="password" autocomplete="current-password">
        <p class="muted small">Use o usuário criado no Supabase Auth e cadastrado na tabela admins.</p>
        <button class="btn red" data-action="admin-login">Entrar</button>
        <button type="button" class="btn ghost" data-action="admin-forgot" style="margin-top:8px">Esqueci minha senha</button>`
      : `
        <p>Sem backend conectado, o painel usa os dados locais de demonstração, incluindo sessões registradas neste navegador.</p>
        <button class="btn red" data-action="admin-demo-login">Abrir painel de demonstração</button>`}
      ${renderInstallButton()}
    </section>`;
  }
  if (!state.adminData) {
    return `<section class="card"><h2>Carregando painel...</h2><p class="muted">Buscando alunos, fichas, biblioteca, treinos e sessões.</p></section>`;
  }

  const entries = adminEntries();
  const entry = selectedAdminEntry(entries);
  if (entry) {
    state.selectedEntryKey = entry.key;
    state.selectedStudentId = entry.hasPortal ? entry.studentId : null;
    ensureAdminDrafts(entry);
  }
  const counts = {
    ativos: entries.filter((e) => e.active).length,
    inativos: entries.filter((e) => !e.active).length,
    todos: entries.length
  };
  const tab = state.adminTab;
  const tabBtn = (id, label) => `<button type="button" role="tab" aria-selected="${tab === id}"
    class="tab ${tab === id ? "active" : ""}" data-action="admin-tab" data-tab="${id}">${label}</button>`;

  return `
  <section class="hero"><h1>Painel do Tiago</h1>
  <p>${BACKEND ? "Conectado ao Supabase. Toque num aluno para abrir a ficha: cadastro, anamnese, avaliações e treino editáveis no celular." : "Demonstração local: nada aqui sincroniza com outro aparelho."}</p></section>
  <div class="row spread" style="margin:14px 0">
    <span class="badge ${BACKEND ? "green" : "amber"}">${BACKEND ? "Backend conectado" : "Modo demonstração"}</span>
    <span class="row" style="gap:8px;align-items:flex-start">${renderInstallButton()}<button class="btn ghost small" data-action="admin-logout">Sair do painel</button></span>
  </div>
  ${state.adminFilesError ? `<div class="file-alert error" role="alert">${esc(state.adminFilesError)}</div>` : ""}
  <div class="tabs" role="tablist" aria-label="Áreas do painel">
    ${[["alunos", "Alunos"], ["prescrever", "Prescrever"], ["financeiro", "Financeiro"], ["formularios", `Formulários${formPendingSubmissions(formSubmissions()).length ? ` (${formPendingSubmissions(formSubmissions()).length})` : ""}`], ["dados", `Dados${pendingProfileRequests().length ? ` (${pendingProfileRequests().length})` : ""}`]].map(([id, label]) =>
      `<button type="button" role="tab" aria-selected="${state.adminArea === id}"
        class="tab ${state.adminArea === id ? "active" : ""}"
        data-action="admin-area" data-area="${id}">${label}</button>`).join("")}
  </div>
  ${state.adminArea === "prescrever" ? renderPrescrever() : state.adminArea === "financeiro" ? renderFinanceiro() : state.adminArea === "formularios" ? renderFormularios() : state.adminArea === "dados" ? renderProfileRequests() : `
  <section class="card export-card" aria-label="Exportar alterações">
    <div class="row spread"><h2>Exportar alterações</h2>
    <button type="button" class="btn red small" data-action="export-changes">Exportar alterações</button></div>
    <p class="small muted">Baixa um JSON com as fichas (student_files), relatórios
    (assessment_reports) e cobranças (monthly_charges) alterados no período,
    para sincronizar de volta ao GEST_TE.</p>
    <div class="grid two">
      <div><label for="export-range">Período</label>
        <select id="export-range">
          <option value="30" ${state.exportRange === "30" ? "selected" : ""}>Últimos 30 dias</option>
          <option value="90" ${state.exportRange === "90" ? "selected" : ""}>Últimos 90 dias</option>
          <option value="tudo" ${state.exportRange === "tudo" ? "selected" : ""}>Tudo</option>
          <option value="data" ${state.exportRange === "data" ? "selected" : ""}>Desde uma data…</option>
        </select></div>
      ${state.exportRange === "data" ? `<div><label for="export-since">Alterado desde</label>
        <input id="export-since" type="date" value="${esc(state.exportSinceDate)}"></div>` : ""}
    </div>
    ${state.exportNotice ? `<p class="small" role="status">${esc(state.exportNotice)}</p>` : ""}
  </section>

  <div class="admin-layout">
    <aside>
      <section class="card" aria-label="Lista de alunos">
        <h2>Alunos</h2>
        <label for="admin-search">Buscar por nome</label>
        <input id="admin-search" type="search" autocomplete="off"
          placeholder="Digite parte do nome…" value="${esc(state.adminSearch)}">
        <div class="tabs" role="tablist" aria-label="Filtro de alunos">
          ${[["ativos", `Ativos (${counts.ativos})`],
             ["inativos", `Inativos (${counts.inativos})`],
             ["todos", `Todos (${counts.todos})`]].map(([id, label]) =>
            `<button type="button" role="tab" aria-selected="${state.adminFilter === id}"
              class="tab ${state.adminFilter === id ? "active" : ""}"
              data-action="admin-filter" data-filter="${id}">${label}</button>`).join("")}
        </div>
        <div id="admin-student-list">${renderStudentListItems(entries)}</div>
        <label for="new-student-name">Novo aluno (acesso ao app)</label>
        <input id="new-student-name" placeholder="Nome do aluno">
        <button type="button" class="btn red" data-action="create-student" style="margin-top:10px">Criar e gerar código</button>
        <p class="small muted">Aluno novo criado aqui ganha acesso e treino na hora;
        a ficha completa (cadastro/anamnese) nasce no GEST_TE e chega na sincronização.</p>
      </section>
    </aside>

    <div>
      ${entry ? `<section class="card ficha" id="admin-ficha" aria-label="Ficha de ${esc(entry.name)}">
        <div class="ficha-head">
          <div>
            <h2>${esc(entry.name)}</h2>
            <span class="list-item-badges">
              <span class="badge ${entry.active ? "green" : ""}">${entry.active ? "Ativo" : "Inativo"}</span>
              ${entry.file?.modality ? `<span class="badge">${esc(entry.file.modality)}</span>` : ""}
              ${!entry.file ? `<span class="badge amber">sem ficha do GEST_TE</span>` : ""}
              ${entry.file && !entry.hasPortal ? `<span class="badge amber">sem acesso ao app</span>` : ""}
            </span>
          </div>
          <div class="ficha-actions">
            ${entry.hasPortal ? `<button type="button" class="btn ghost small" data-action="rotate-code" data-id="${entry.studentId}">Gerar novo código</button>` : ""}
            <button type="button" class="btn light small" data-action="toggle-entry" data-key="${esc(entry.key)}">${entry.active ? "Desativar" : "Ativar"}</button>
            <button type="button" class="btn ghost small" data-action="admin-tab" data-tab="treino">Editar treino</button>
            ${entry.hasPortal ? `<button type="button" class="btn red small" data-action="open-prescrever" data-student-id="${entry.studentId}">Prescrever treino</button>` : ""}
          </div>
        </div>
        ${entry.hasPortal ? `<p class="small muted">Gerar novo código invalida o anterior imediatamente.</p>
        <div class="row" style="gap:8px;margin:8px 0">
          <button type="button" class="btn ghost small" data-action="view-code" data-id="${entry.studentId}">Ver código de acesso do aluno</button>
          ${state.viewedCode?.studentId === entry.studentId && state.viewedCode.code ? `<button type="button" class="btn light small" data-action="copy-code">Copiar código</button>` : ""}
        </div>
        ${state.viewedCode?.studentId === entry.studentId ? (state.viewedCode.code
          ? `<div class="codebox">${esc(state.viewedCode.code)}</div><p class="small muted">Código atual do aluno — visível só neste painel.</p>`
          : `<p class="small" role="status">Este código foi gerado antes de ficar guardado no painel e não dá para recuperar (ele era salvo só como hash). Gere um novo código: o novo fica visível aqui sempre que você precisar. Atenção: gerar novo invalida o atual, então envie o novo ao aluno.</p>`) : ""}` : ""}
        ${state.generatedCode ? `<p><strong>Código gerado — entregue ao aluno:</strong></p><div class="codebox">${esc(state.generatedCode)}</div><p class="small muted">Ele fica guardado e visível neste painel em “Ver código de acesso do aluno”.</p>` : ""}
        ${fileNoticeHtml()}
        <div class="tabs ficha-tabs" role="tablist" aria-label="Ficha do aluno">
          ${tabBtn("cadastro", "Cadastro")}${tabBtn("anamnese", "Anamnese")}
          ${tabBtn("avaliacoes", "Avaliações")}${tabBtn("treino", "Treino")}${tabBtn("monitoramento", "Monitoramento")}
        </div>
        ${tab === "cadastro" ? renderCadastroTab(entry)
          : tab === "anamnese" ? renderAnamneseTab(entry)
          : tab === "avaliacoes" ? renderAdminAssessmentsTab(entry)
          : tab === "monitoramento" ? renderMonitoringTab(entry)
          : renderTreinoTab(entry)}
      </section>` : `<section class="card"><h2>Nenhum aluno</h2>
        <p>Crie o primeiro aluno na lista ao lado ou sincronize as fichas do GEST_TE.</p></section>`}
    </div>
  </div>`}`;
}

/* ---------- Dados: demonstração e backend ---------- */
function portalFromDemo(code) {
  const student = demoDb.students.find(s => s.active && s.access_code === code);
  if (!student) throw new Error("Código inválido ou aluno inativo.");
  const exById = Object.fromEntries(demoDb.exercises.map(e=>[e.id,e]));
  const weExercise = Object.fromEntries(demoDb.workoutExercises.map(we=>[we.id,we.exercise_id]));
  const ownSessions = new Set(demoDb.sessions.filter(s=>s.student_id===student.id).map(s=>s.id));
  const lastLoad = teLastLoadByExercise(
    (demoDb.setLogs || []).filter(l=>ownSessions.has(l.session_id)), weExercise);
  return {
    student: {id:student.id,name:student.name},
    workouts: demoDb.workouts.filter(w=>w.student_id===student.id && w.active)
      .sort((a,b)=>a.sort_order-b.sort_order)
      .map(w=>({...w,exercises:demoDb.workoutExercises.filter(we=>we.workout_id===w.id)
        .sort((a,b)=>a.sort_order-b.sort_order)
        .map(we=>({...we,...exById[we.exercise_id],id:we.id,exercise_id:we.exercise_id,
          last_load_kg:lastLoad[we.exercise_id] ?? null}))}))
  };
}

async function loadAdminData() {
  if (!BACKEND) {
    state.adminFilesError = "";
    state.adminData = {
      students: demoDb.students.map(({access_code, ...s}) => s),
      exercises: demoDb.exercises,
      workouts: demoDb.workouts,
      workoutExercises: demoDb.workoutExercises,
      sessions: demoDb.sessions,
      setLogs: demoDb.setLogs,
      studentFiles: demoDb.studentFiles || [],
      monthlyCharges: demoDb.monthlyCharges || [],
      monthlyChargesError: "",
      assessments: demoDb.assessments || [],
      assessmentReports: demoDb.assessmentReports || [],
      assessmentPhotos: demoDb.assessmentPhotos || [],
      formSubmissions: demoDb.formSubmissions || [],
      recoveryCheckins: demoDb.recoveryCheckins || [],
      profileRequests: demoDb.profileChangeRequests || []
    };
    return;
  }
  const queries = [
    sb.from("students").select("id,name,active,created_at").order("name"),
    sb.from("exercises").select("id,name,muscle_group,gif_url,video_url").order("muscle_group").order("name"),
    sb.from("workouts").select("id,student_id,name,title,active,sort_order,microcycle_name,microcycle_starts_on,microcycle_ends_on,objective,warmup,cardio_weekly_minutes,mobility").order("sort_order"),
    sb.from("workout_exercises").select("id,workout_id,exercise_id,sets,reps,prescribed_load_kg,rest_seconds,sort_order,notes,biset_group").order("sort_order"),
    sb.from("sessions").select("id,student_id,workout_id,started_at,ended_at,total_seconds,session_rpe,comment,status").order("started_at",{ascending:false})
  ];
  /* Ficha (student_files) e avaliações: leitura tolerante. Se a tabela
     ainda não foi criada/sincronizada, o painel continua funcionando
     (lista, código, treino, sessões) e avisa, em vez de travar tudo. */
  const fileQueries = [
    sb.from("student_files").select("gest_id,student_id,active,name,modality,birth_date,whatsapp,email,objective,weekly_frequency,monthly_fee,due_day,profile,anamnesis,updated_at,gest_synced_at").order("name"),
    sb.from("assessments").select("id,gest_id,student_id,student_gest_id,type,assessed_on,weight_kg,height_m,body_fat_pct,fat_mass_kg,lean_mass_kg,bmi,whr,data,conclusion,notes,shared,updated_at").order("assessed_on",{ascending:false}),
    sb.from("assessment_reports").select("id,gest_id,student_id,student_gest_id,title,period_label,next_steps,approved,assessment_gest_ids,data,updated_at").order("updated_at",{ascending:false}),
    sb.from("assessment_photos").select("id,gest_id,assessment_id,assessment_gest_id,student_id,student_gest_id,kind,caption,shared_with_student,updated_at"),
    sb.from("form_submissions").select("id,invite_id,payload,status,submitted_at,reviewed_at,approved_gest_id").order("submitted_at",{ascending:false}),
    sb.from("monthly_charges").select("id,gest_id,student_gest_id,student_id,student_name,competence,kind,description,amount,due_day,paid,paid_amount,paid_on,payment_method,notes,sessions_total,sessions_used,starts_on,valid_until,session_log,origin,updated_at,gest_synced_at").order("competence",{ascending:false})
  ];
  const [results, fileResults] = await Promise.all([
    Promise.all(queries), Promise.all(fileQueries)
  ]);
  const failed = results.find(r=>r.error);
  if (failed) throw new Error(failed.error.message);
  const [students,exercises,workouts,workoutExercises,sessions] = results.map(r=>r.data || []);
  /* Monitoramento (migração 30): reps_done e recovery_checkins são
     tolerantes — sem a migração, painel funciona e volume fica sem
     reps reais até ela rodar. */
  let setLogsResult = await sb.from("set_logs")
    .select("id,session_id,workout_exercise_id,set_number,load_kg,duration_seconds,rpe,reps_done,completed_at");
  if (setLogsResult.error) {
    setLogsResult = await sb.from("set_logs")
      .select("id,session_id,workout_exercise_id,set_number,load_kg,duration_seconds,rpe,completed_at");
  }
  if (setLogsResult.error) throw new Error(setLogsResult.error.message);
  const setLogs = setLogsResult.data || [];
  const recoveryResult = await sb.from("recovery_checkins")
    .select("id,student_id,week_start,energy,sleep,soreness,stress,mood,comment,created_at")
    .order("week_start",{ascending:false});
  const recoveryCheckins = recoveryResult.error ? [] : (recoveryResult.data || []);
  /* Capa/Meus dados (migração 43): tolerante sem a migração. */
  const profileResult = await sb.from("profile_change_requests")
    .select("id,student_id,student_name,changes,status,created_at,reviewed_at")
    .order("created_at",{ascending:false});
  const profileRequests = profileResult.error ? [] : (profileResult.data || []);
  const [studentFiles,assessments,assessmentReports,assessmentPhotos,formSubmissions,monthlyCharges] =
    fileResults.map(r=>r.error ? [] : (r.data || []));
  state.formError = fileResults[4]?.error
    ? "Formulários ainda não liberados no Supabase: rode as migrações 20 e 23 (sync/20-formulario-migracao.sql e sync/23-formulario-sem-codigo.sql) para ativar envio sem código e aprovação."
    : "";
  state.adminFilesError = fileResults[0].error
    ? "As fichas do GEST_TE (student_files) ainda não estão disponíveis no Supabase: lista, código, treino e sessões funcionam; cadastro/anamnese liberam depois da sincronização."
    : "";
  state.adminData = {students,exercises,workouts,workoutExercises,sessions,setLogs,recoveryCheckins,
    studentFiles,assessments,assessmentReports,assessmentPhotos,monthlyCharges,formSubmissions,profileRequests,
    monthlyChargesError: fileResults[5]?.error
      ? "O financeiro (monthly_charges) ainda não está disponível no Supabase: rode a migração 09 e o sync 10 para liberar."
      : ""};
}
async function refreshAdmin(message) {
  await loadAdminData();
  render();
  if (message) toast(message);
}

function generateCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const part = () => Array.from({length:4},()=>alphabet[Math.floor(Math.random()*alphabet.length)]).join("");
  return `TE-${part()}-${part()}`;
}

/* ---------- Ações do aluno ---------- */
async function studentLogin(codeOverride, {automatic = false} = {}) {
  const code = String(codeOverride ?? $("#access-code")?.value ?? "")
    .trim().toUpperCase();
  if (!code) return toast("Digite o código de acesso.");
  state.busy = true; render();
  try {
    if (BACKEND) {
      const {data,error} = await sb.rpc("student_get_portal",{p_access_code:code});
      if (error) throw new Error("Código inválido ou aluno inativo.");
      state.portal = data;
    } else {
      state.portal = portalFromDemo(code);
    }
    state.accessCode = code;
    rememberAccessCode(code);
    state.selectedWorkoutId = state.portal.workouts[0]?.id || null;
    state.summary = null;
    state.studentTab = "capa";
    state.myData = {status: "idle", current: null, pending: null, draft: null, busy: false, notice: null};
    state.assessments = {status: "idle", data: null, error: ""};
    state.gamification = {status: "idle", data: null};
    state.recovery = {status: "idle", current: null, last: null, draft: {}, comment: "", busy: false, snoozeDay: ""};
    state.assessmentMetric = "weight";
    await loadGamification(true);
    await loadRecovery();
    await loadMyData();
    restoreCurrentSession();
    if (state.session) state.studentTab = "treino";
    if (!automatic) toast(`Bem-vindo, ${state.portal.student.name}.`);
  } catch (e) {
    /* Código lembrado que não vale mais (trocado pelo Tiago ou aluno
       inativo): apaga para não tentar de novo a cada abertura e pede
       o código novo. Falha de rede mantém o código guardado. */
    if (automatic && /inválido|inativo|não encontrado/i.test(e.message || "")) {
      forgetAccessCode(); state.accessCode = "";
      toast("Teu código guardado não vale mais. Digita o código novo entregue pelo Tiago.");
    } else {
      toast(automatic
        ? "Não consegui entrar automaticamente agora. Confere a internet e toca em Entrar."
        : (e.message || "Não foi possível entrar."));
    }
  } finally {
    state.busy = false; render();
  }
}

/* Não há bloco nem botão separado de iniciar o treino: a sessão nasce
   automaticamente, em segundo plano, no primeiro toque em "Iniciar série",
   com o instante desse toque como início registrado da sessão. */
async function startSession(startedAtEpoch = Date.now()) {
  const workout = currentWorkout();
  if (!workout || state.sessionStarting) return false;
  if (state.session) return state.session.workoutId === workout.id;
  state.sessionStarting = true;
  const startedAt = new Date(startedAtEpoch);
  let id = uid();
  try {
    if (BACKEND) {
      const {data,error} = await sb.rpc("student_start_session",{
        p_access_code:state.accessCode,p_workout_id:workout.id,p_started_at:startedAt.toISOString()
      });
      if (error) throw error;
      id = data.id;
    } else {
      demoDb.sessions.push({
        id,student_id:state.portal.student.id,workout_id:workout.id,
        started_at:startedAt.toISOString(),ended_at:null,total_seconds:null,
        session_rpe:null,comment:null,status:"in_progress"
      });
      saveDemoDb();
    }
    state.session = {
      id,workoutId:workout.id,startedAtEpoch:startedAt.getTime(),
      pausedAt:null,pausedTotalMs:0,sets:{},
      loads:Object.fromEntries(workout.exercises.map(e=>[
        e.id,
        num(document.querySelector(`[data-load-input="${e.id}"]`)?.value,
            state.loadDrafts[e.id] ?? teInitialLoadKg(e))
      ])),
      sessionRpe:null,comment:"",pendingRpe:null
    };
    state.summary = null;
    saveCurrentSession();
    return true;
  } catch (e) {
    toast(e.message || "Erro ao iniciar o treino.");
    return false;
  } finally {
    state.sessionStarting = false;
  }
}

async function persistSet(weId, setNumber) {
  const st = getSetState(weId,setNumber);
  const load = num(state.session?.loads?.[weId]);
  if (BACKEND) {
    const {error} = await sb.rpc("student_log_set",{
      p_access_code:state.accessCode,
      p_session_id:state.session.id,
      p_workout_exercise_id:weId,
      p_set_number:setNumber,
      p_load_kg:load,
      p_duration_seconds:st.duration_seconds,
      p_rpe:st.rpe,
      p_reps_done:st.reps_done ?? null,
      p_completed_at:new Date().toISOString()
    });
    if (error) throw error;
  } else {
    const existing = demoDb.setLogs.find(l=>l.session_id===state.session.id &&
      l.workout_exercise_id===weId && l.set_number===setNumber);
    const record = {
      id:existing?.id || uid(),session_id:state.session.id,workout_exercise_id:weId,
      set_number:setNumber,load_kg:load,duration_seconds:st.duration_seconds,
      rpe:st.rpe,reps_done:st.reps_done ?? null,completed_at:new Date().toISOString()
    };
    if (existing) Object.assign(existing,record); else demoDb.setLogs.push(record);
    saveDemoDb();
  }
}

async function deletePersistedSet(weId, setNumber) {
  if (BACKEND) {
    const {error} = await sb.rpc("student_delete_set",{
      p_access_code:state.accessCode,
      p_session_id:state.session.id,
      p_workout_exercise_id:weId,
      p_set_number:setNumber
    });
    if (error) throw error;
  } else {
    demoDb.setLogs = demoDb.setLogs.filter(l=>!(l.session_id===state.session.id &&
      l.workout_exercise_id===weId && l.set_number===setNumber));
    saveDemoDb();
  }
}

function startRest(seconds, options = {}) {
  if (!seconds) return;
  unlockAudio();
  state.restTotal = seconds;
  state.restEndsAt = Date.now() + seconds * 1000;
  state.restLock = Boolean(options.lock);
  state.restTargetName = options.targetName || null;
  /* Persiste junto da sessão: recarregar a página no meio do intervalo
     não pula a contagem nem a trava do próximo início. */
  if (state.session) {
    state.session.rest = {
      endsAt: state.restEndsAt, total: seconds,
      lock: state.restLock, targetName: state.restTargetName
    };
  }
}
function clearRest() {
  state.restEndsAt = null;
  state.restTotal = 0;
  state.restLock = false;
  state.restTargetName = null;
  if (state.session) delete state.session.rest;
}
function restLocked() {
  return Boolean(state.restLock && state.restEndsAt && Date.now() < state.restEndsAt);
}

/* Sinal sonoro do fim do intervalo/descanso: três bipes fortes.
   O AudioContext precisa nascer/retomar num toque da aluna (exigência do
   navegador móvel, sobretudo iPhone): ele é destravado já no primeiro
   toque em "Iniciar série" (e em qualquer toque) e reutilizado no apito.
   Se o contexto estiver suspenso quando o intervalo acaba, os bipes só
   são agendados depois que o resume() confirma — agendar com o relógio
   do contexto parado era um caminho para o som nunca sair.
   audioDebug fica exposto em window.__TE_AUDIO_DEBUG__ para conferir, no
   aparelho ou em teste instrumentado, que o som foi de fato disparado. */
const audioDebug = {
  contextsCreated: 0, unlockAttempts: 0, primes: 0, primed: false,
  beepsScheduled: 0, oscillatorsStarted: 0,
  lastBeepAt: null, lastContextState: null, lastFrequencies: [], lastPeakGain: null
};
if (typeof window !== "undefined") window.__TE_AUDIO_DEBUG__ = audioDebug;
let audioCtx = null;
function unlockAudio() {
  audioDebug.unlockAttempts++;
  try {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
      audioDebug.contextsCreated++;
    }
    audioDebug.lastContextState = audioCtx.state;
    if (audioCtx.state === "suspended") {
      const resumed = audioCtx.resume();
      if (resumed && resumed.catch) resumed.catch(() => {});
    }
    if (!audioDebug.primed) {
      /* Toque silencioso de destrave: alguns navegadores só liberam a
         saída de áudio depois do primeiro som iniciado num gesto. */
      const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
      gain.gain.setValueAtTime(.00001, audioCtx.currentTime);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(audioCtx.currentTime);
      osc.stop(audioCtx.currentTime + .01);
      audioDebug.primed = true;
      audioDebug.primes++;
    }
    return audioCtx;
  } catch (_) { return null; }
}
function beep() {
  try { navigator.vibrate?.([300,100,300,100,450]); } catch (_) {}
  const ctx = unlockAudio();
  if (!ctx) return;
  const schedule = () => {
    try {
      const t0 = ctx.currentTime + .02;
      const frequencies = [1046.5, 1046.5, 1318.5];
      frequencies.forEach((frequency, i) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = "square";
        osc.frequency.value = frequency;
        gain.gain.setValueAtTime(.0001, t0 + i * .38);
        gain.gain.exponentialRampToValueAtTime(.5, t0 + i * .38 + .015);
        gain.gain.setValueAtTime(.5, t0 + i * .38 + .26);
        gain.gain.exponentialRampToValueAtTime(.0001, t0 + i * .38 + .34);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(t0 + i * .38); osc.stop(t0 + i * .38 + .36);
        audioDebug.oscillatorsStarted++;
      });
      audioDebug.beepsScheduled++;
      audioDebug.lastBeepAt = Date.now();
      audioDebug.lastContextState = ctx.state;
      audioDebug.lastFrequencies = frequencies;
      audioDebug.lastPeakGain = .5;
    } catch (_) {}
  };
  if (ctx.state === "suspended") {
    const resumed = ctx.resume();
    if (resumed && resumed.then) resumed.then(schedule).catch(schedule);
    else schedule();
  } else {
    schedule();
  }
}

async function finishSession() {
  if (!state.session) return;
  if (state.session.pendingRpe) return toast("Responda o esforço da última série para continuar.");
  const workout = currentWorkout();
  const total = sessionElapsed();
  const comment = $("#session-comment")?.value.trim() || "";
  const rpe = state.session.sessionRpe;
  try {
    if (BACKEND) {
      const {error} = await sb.rpc("student_finish_session",{
        p_access_code:state.accessCode,p_session_id:state.session.id,
        p_ended_at:new Date().toISOString(),p_total_seconds:total,
        p_session_rpe:rpe,p_comment:comment || null
      });
      if (error) throw error;
    } else {
      const s = demoDb.sessions.find(x=>x.id===state.session.id);
      if (s) Object.assign(s,{
        ended_at:new Date().toISOString(),total_seconds:total,
        session_rpe:rpe,comment:comment || null,status:"finished"
      });
      saveDemoDb();
    }
    const rows = [];
    for (const ex of workout.exercises) {
      for (let n=1;n<=ex.sets;n++) {
        const st = getSetState(ex.id,n);
        if (st.status === "done") rows.push({
          exercise:ex.name,set:n,reps:st.reps_done ?? null,load:num(state.session.loads[ex.id]),
          duration:st.duration_seconds || 0,rpe:st.rpe
        });
      }
    }
    const gamBefore = state.gamification.data;
    const gamAfter = await loadGamification();
    state.summary = {
      workoutName:workout.name,total_seconds:total,session_rpe:rpe,
      comment,doneSets:rows.length,rows,
      gamification: gamAfter ? {
        xpGain: Math.max(0, gamAfter.xp - (gamBefore?.xp || 0)),
        weekBonus: gamAfter.weeksClosed > (gamBefore?.weeksClosed || 0),
        levelUp: gamAfter.level > (gamBefore?.level || 1),
        level: gamAfter.level, title: gamAfter.title, xp: gamAfter.xp,
        xpToNext: gamAfter.xpToNext, nextLevel: gamAfter.nextLevel,
        streak: gamAfter.streak
      } : null
    };
    state.session = null;
    clearRest();
    saveCurrentSession(); render();
    showPointsGain(gamBefore, gamAfter);
    $("#summary")?.scrollIntoView({behavior:"smooth"});
    toast(BACKEND ? "Sessão registrada e enviada ao Tiago." : "Sessão registrada na demonstração.");
  } catch (e) { toast(e.message || "Erro ao finalizar sessão."); }
}

/* ---------- Ações do painel ---------- */
async function adminLogin() {
  if (!BACKEND) {
    state.adminDemo = true;
    await loadAdminData(); render(); return;
  }
  const email = $("#admin-email").value.trim();
  const password = $("#admin-password").value;
  const {data,error} = await sb.auth.signInWithPassword({email,password});
  if (error) return toast("E-mail ou senha inválidos.");
  state.adminUser = data.user;
  try { await refreshAdmin("Painel carregado."); }
  catch (e) { toast(`Login ok, mas sem acesso admin: ${e.message}`); }
}

async function adminForgotPassword() {
  const email = $("#admin-email")?.value.trim() || "";
  if (!email) { toast("Digite seu e-mail no campo acima e toque em Esqueci minha senha."); $("#admin-email")?.focus(); return; }
  state.adminEmail = email;
  const {error} = await sb.auth.resetPasswordForEmail(email, {
    redirectTo: location.origin + location.pathname
  });
  state.adminNotice = error
    ? "Não consegui enviar agora. Confira o e-mail e tente de novo em alguns minutos."
    : "Se este e-mail estiver cadastrado, enviamos um link para definir uma nova senha. Abra o e-mail mais recente e toque no link.";
  render();
}

async function viewStudentCode(studentId) {
  try {
    if (BACKEND) {
      const {data, error} = await sb.rpc("admin_get_student_access_code", {p_student_id: studentId});
      if (error) throw error;
      state.viewedCode = {studentId, code: data || ""};
    } else {
      const st = demoDb.students.find(x => x.id === studentId);
      state.viewedCode = {studentId, code: st?.access_code || ""};
    }
    render();
  } catch (e) {
    toast(/admin_get_student_access_code|function/i.test(e.message || "")
      ? "Falta ativar no Supabase (migração 31) para ver os códigos guardados."
      : (e.message || "Erro ao buscar o código."));
  }
}

async function createStudent() {
  const name = $("#new-student-name").value.trim();
  if (!name) return toast("Digite o nome do aluno.");
  try {
    if (BACKEND) {
      const {data,error} = await sb.rpc("admin_create_student",{p_name:name});
      if (error) throw error;
      state.generatedCode = data.access_code;
      state.selectedStudentId = data.id;
      state.selectedEntryKey = `s:${data.id}`;
    } else {
      const student = {id:uid(),name,active:true,access_code:generateCode()};
      demoDb.students.push(student); saveDemoDb();
      state.generatedCode = student.access_code;
      state.selectedStudentId = student.id;
      state.selectedEntryKey = `s:${student.id}`;
    }
    await refreshAdmin("Aluno criado. Entregue o código gerado.");
  } catch (e) { toast(e.message || "Erro ao criar aluno."); }
}

async function rotateCode(studentId) {
  if (!confirm("Gerar um novo código? O código atual deixará de funcionar.")) return;
  try {
    if (BACKEND) {
      const {data,error} = await sb.rpc("admin_set_student_access_code",{p_student_id:studentId,p_access_code:null});
      if (error) throw error;
      state.generatedCode = data;
    } else {
      const s = demoDb.students.find(x=>x.id===studentId);
      s.access_code = generateCode(); saveDemoDb();
      state.generatedCode = s.access_code;
    }
    await refreshAdmin("Novo código gerado.");
  } catch (e) { toast(e.message || "Erro ao gerar código."); }
}

async function updateTable(table, id, patch, demoArray) {
  if (BACKEND) {
    const {error} = await sb.from(table).update(patch).eq("id",id);
    if (error) throw error;
  } else {
    const row = demoArray.find(x=>x.id===id);
    if (row) Object.assign(row,patch);
    saveDemoDb();
  }
}


/* ---------- Ações da ficha do aluno ---------- */
function currentAdminEntry() {
  const entries = adminEntries();
  const entry = selectedAdminEntry(entries);
  if (entry) ensureAdminDrafts(entry);
  return entry;
}
async function reloadAdminKeepingNotice(notice) {
  state.draftKey = null;
  await loadAdminData();
  state.fileNotice = notice;
  render();
  if (notice) toast(notice.text);
}
function demoTouch(row) { row.updated_at = new Date().toISOString(); }

async function saveCadastro() {
  const entry = currentAdminEntry();
  if (!entry) return;
  const {errors, patch} = validateCadastro(state.cadastroDraft);
  if (errors.length) {
    state.fileNotice = {kind:"error", text: errors.join(" ")};
    render();
    return;
  }
  try {
    if (entry.file) {
      /* Frequência mora no Cadastro; espelha em anamnesis.data.weeklyFrequency
         para o GEST_TE não ver dois valores diferentes. */
      const anam = buildAnamnesisJson(entry.file.anamnesis || {},
        {...state.anamDraft,
         data: {...state.anamDraft.data, weeklyFrequency: patch.weekly_frequency}});
      const {billing_mode, ...patchCols} = patch;
      const profile = {...(entry.file.profile || {}), billing_mode};
      const fullPatch = {...patchCols, profile, anamnesis: anam};
      if (BACKEND) {
        await saveStudentFileRow(sb, entry.gestId, fullPatch);
      } else {
        const row = demoDb.studentFiles.find((f) => String(f.gest_id) === String(entry.gestId));
        if (row) { Object.assign(row, fullPatch); demoTouch(row); }
        saveDemoDb();
      }
    }
    /* Nome/ativo também no acesso ao app, para o aluno ver o nome certo
       e o código respeitar ativo/inativo. */
    if (entry.hasPortal) {
      await updateTable("students", entry.studentId,
        {name: patch.name, active: patch.active}, demoDb?.students || []);
    }
    await reloadAdminKeepingNotice({kind:"ok",
      text: `Cadastro de ${patch.name} salvo.`});
  } catch (e) {
    state.fileNotice = {kind:"error",
      text: `Não foi possível salvar o cadastro: ${e.message || "tente de novo."}`};
    render();
  }
}

async function saveAnamnese() {
  const entry = currentAdminEntry();
  if (!entry?.file) return;
  try {
    const json = buildAnamnesisJson(entry.file.anamnesis || {}, state.anamDraft);
    if (BACKEND) {
      await saveStudentFileRow(sb, entry.gestId, {anamnesis: json});
    } else {
      const row = demoDb.studentFiles.find((f) => String(f.gest_id) === String(entry.gestId));
      if (row) { row.anamnesis = json; demoTouch(row); }
      saveDemoDb();
    }
    await reloadAdminKeepingNotice({kind:"ok",
      text: `Anamnese de ${entry.name} salva.`});
  } catch (e) {
    state.fileNotice = {kind:"error",
      text: `Não foi possível salvar a anamnese: ${e.message || "tente de novo."}`};
    render();
  }
}

async function toggleEntryActive(entry) {
  const next = !entry.active;
  try {
    if (entry.file) {
      if (BACKEND) await saveStudentFileRow(sb, entry.gestId, {active: next});
      else {
        const row = demoDb.studentFiles.find((f) => String(f.gest_id) === String(entry.gestId));
        if (row) { row.active = next; demoTouch(row); }
        saveDemoDb();
      }
    }
    if (entry.hasPortal) {
      await updateTable("students", entry.studentId, {active: next},
        demoDb?.students || []);
    }
    await reloadAdminKeepingNotice({kind:"ok",
      text: next ? `${entry.name} ativado.` : `${entry.name} desativado.`});
  } catch (e) {
    state.fileNotice = {kind:"error",
      text: `Não foi possível ${next ? "ativar" : "desativar"}: ${e.message || "tente de novo."}`};
    render();
  }
}

function reportPatchFromEditor(reportId) {
  const title = $(`#report-title-${CSS.escape(reportId)}`)?.value.trim() || "";
  const period = $(`#report-period-${CSS.escape(reportId)}`)?.value.trim() || "";
  const steps = $(`#report-steps-${CSS.escape(reportId)}`)?.value.trim() || "";
  const ids = $$(`[data-report-assessment="${CSS.escape(reportId)}"]:checked`)
    .map((el) => Number(el.value)).filter((n) => Number.isFinite(n));
  return {title: title || null, period_label: period || null,
    next_steps: steps || null, assessment_gest_ids: ids};
}
async function saveReport(reportId, flipApproved = false) {
  const report = state.adminData.assessmentReports
    .find((r) => String(r.id) === String(reportId));
  if (!report) return;
  const patch = reportPatchFromEditor(reportId);
  if (flipApproved) patch.approved = !report.approved;
  try {
    if (BACKEND) {
      await saveReportRow(sb, report.id, patch);
    } else {
      const row = demoDb.assessmentReports.find((r) => String(r.id) === String(report.id));
      if (row) { Object.assign(row, patch); demoTouch(row); }
      saveDemoDb();
    }
    const approvedNow = flipApproved ? patch.approved : report.approved;
    await reloadAdminKeepingNotice({kind:"ok", text: flipApproved
      ? (approvedNow ? "Relatório aprovado: agora o aluno vê na aba Avaliações."
                     : "Relatório desaprovado: o aluno não vê mais.")
      : "Relatório salvo."});
  } catch (e) {
    state.fileNotice = {kind:"error",
      text: `Não foi possível salvar o relatório: ${e.message || "tente de novo."}`};
    render();
  }
}
async function createReport() {
  const entry = currentAdminEntry();
  if (!entry?.studentId || entry.gestId === null || entry.gestId === undefined) return;
  const row = {
    id: uid(), gest_id: newPanelReportGestId(),
    student_id: entry.studentId, student_gest_id: entry.gestId,
    title: "Novo relatório", period_label: null, next_steps: null,
    approved: false, assessment_gest_ids: [], data: {}
  };
  try {
    if (BACKEND) {
      const {id, ...insertRow} = row;
      await createReportRow(sb, insertRow);
    } else {
      demoDb.assessmentReports.push({...row, updated_at: new Date().toISOString()});
      saveDemoDb();
    }
    state.adminTab = "avaliacoes";
    await reloadAdminKeepingNotice({kind:"ok",
      text: "Relatório criado como rascunho. Edite, selecione as avaliações e aprove para o aluno ver."});
  } catch (e) {
    state.fileNotice = {kind:"error",
      text: `Não foi possível criar o relatório: ${e.message || "tente de novo."}`};
    render();
  }
}
async function toggleShared(kind, id) {
  const isPhoto = kind === "photo";
  const list = isPhoto ? state.adminData.assessmentPhotos : state.adminData.assessments;
  const row = list.find((r) => String(r.id) === String(id));
  if (!row) return;
  const next = isPhoto ? !row.shared_with_student : row.shared === false;
  try {
    if (BACKEND) {
      if (isPhoto) await savePhotoShared(sb, row.id, next);
      else await saveAssessmentShared(sb, row.id, next);
    } else {
      const demoRow = (isPhoto ? demoDb.assessmentPhotos : demoDb.assessments)
        .find((r) => String(r.id) === String(row.id));
      if (demoRow) {
        if (isPhoto) demoRow.shared_with_student = next; else demoRow.shared = next;
        demoTouch(demoRow);
      }
      saveDemoDb();
    }
    await reloadAdminKeepingNotice({kind:"ok", text: isPhoto
      ? (next ? "Foto compartilhada com o aluno." : "Foto não compartilhada com o aluno.")
      : (next ? "Avaliação aparece para o aluno." : "Avaliação oculta para o aluno.")});
  } catch (e) {
    state.fileNotice = {kind:"error",
      text: `Não foi possível alterar: ${e.message || "tente de novo."}`};
    render();
  }
}

/* ---------- Ações do financeiro (Fase 2) ---------- */
async function finReload(notice) {
  await loadAdminData();
  state.finNotice = notice;
  render();
}
async function finSaveCharge(id, patch, okText) {
  try {
    if (BACKEND) {
      await adminUpdateRow(sb, "monthly_charges", "id", id, patch);
    } else {
      const row = (demoDb.monthlyCharges || [])
        .find((c) => String(c.id) === String(id));
      if (row) { Object.assign(row, patch); demoTouch(row); }
      saveDemoDb();
    }
    await finReload({kind: "ok", text: okText});
  } catch (e) {
    state.finNotice = {kind: "error",
      text: `Não foi possível salvar: ${e.message || "tente de novo."}`};
    render();
  }
}
async function finTogglePaid(id) {
  const c = finCharges().find((x) => String(x.id) === String(id));
  if (!c) return;
  const isPaid = finChargeStatus(c) === "pago";
  const patch = isPaid
    ? {paid: false, paid_amount: 0, paid_on: null}
    : {paid: true, paid_amount: Number(c.amount) || 0,
       paid_on: new Date().toISOString().slice(0, 10)};
  await finSaveCharge(id, patch, isPaid
    ? `${c.student_name}: voltou para em aberto.`
    : `${c.student_name}: pago ✓`);
}
async function finSaveEditor(id) {
  const c = finCharges().find((x) => String(x.id) === String(id));
  if (!c) return;
  const val = (suffix) => document.getElementById(`fin-${suffix}-${CSS.escape(id)}`)?.value ?? "";
  const {errors, patch} = validateChargeDraft({
    kind: c.kind, amount: val("amount"), paid_amount: val("paid-amount"),
    due_day: val("due"), description: val("desc"),
    payment_method: val("method"), paid_on: val("paid-on"),
    notes: val("notes"), sessions_total: val("sessions-total"),
    starts_on: val("starts"), valid_until: val("valid")
  });
  if (errors.length) {
    state.finNotice = {kind: "error", text: errors.join(" ")};
    render(); return;
  }
  if (c.kind === "pacote") {
    const used = Number(val("sessions-used"));
    if (!Number.isInteger(used) || used < 0 || used > patch.sessions_total) {
      state.finNotice = {kind: "error",
        text: "Aulas usadas deve ficar entre 0 e o total do pacote."};
      render(); return;
    }
    patch.sessions_used = used;
    /* Mudou a data da venda/início, a entrada muda de mês junto. */
    if (patch.starts_on) {
      patch.competence = `${finSaleMonth(patch.starts_on)}-01`;
    }
  } else {
    delete patch.sessions_total; delete patch.starts_on; delete patch.valid_until;
  }
  state.finEditingId = null;
  await finSaveCharge(id, patch, `Cobrança de ${c.student_name} salva.`);
}
async function finGenerateMonth() {
  const month = state.finMonth || finMonthOf();
  const missing = finMissingMonthly(state.adminData.studentFiles || [],
    finCharges(), month);
  if (!missing.length) return;
  const rows = missing.map((f) => ({
    student_gest_id: f.gest_id, student_id: f.student_id || null,
    student_name: f.name, competence: `${month}-01`, kind: "mensalidade",
    description: `Mensalidade ${month.slice(5)}/${month.slice(0, 4)}`,
    amount: Number(f.monthly_fee), due_day: f.due_day ?? null,
    paid: false, paid_amount: 0, origin: "painel"
  }));
  try {
    if (BACKEND) {
      const {error} = await sb.from("monthly_charges").insert(rows);
      if (error) throw new Error(error.message);
    } else {
      rows.forEach((r) => demoDb.monthlyCharges.push(
        {id: uid(), gest_id: null, paid_on: null, payment_method: null,
         notes: null, sessions_total: null, sessions_used: 0, starts_on: null,
         valid_until: null, session_log: [], gest_synced_at: null,
         updated_at: new Date().toISOString(), ...r}));
      saveDemoDb();
    }
    await finReload({kind: "ok",
      text: `${rows.length} mensalidade(s) de ${finMonthLabel(month)} gerada(s).`});
  } catch (e) {
    state.finNotice = {kind: "error",
      text: `Não foi possível gerar: ${e.message || "tente de novo."}`};
    render();
  }
}
function finApplyPreset(sessions) {
  const saleDay = document.getElementById("fin-new-starts")?.value ||
    new Date().toISOString().slice(0, 10);
  const preset = finPackagePreset(sessions, saleDay);
  if (!preset) return;
  const kind = document.getElementById("fin-new-kind");
  if (kind) kind.value = "pacote";
  const sessionsEl = document.getElementById("fin-new-sessions");
  if (sessionsEl) sessionsEl.value = preset.sessions_total;
  const validEl = document.getElementById("fin-new-valid");
  if (validEl) validEl.value = preset.valid_until;
  const descEl = document.getElementById("fin-new-desc");
  if (descEl && !descEl.value.trim()) descEl.value = preset.description;
  document.getElementById("fin-new-amount")?.focus();
}
async function finCreateCharge() {
  const gestId = Number(document.getElementById("fin-new-student")?.value);
  const kind = document.getElementById("fin-new-kind")?.value || "pacote";
  const file = (state.adminData.studentFiles || [])
    .find((f) => Number(f.gest_id) === gestId);
  if (!file) return;
  const saleDay = document.getElementById("fin-new-starts")?.value ||
    new Date().toISOString().slice(0, 10);
  /* Pacote: competência = mês da venda (starts_on), mesmo com outro
     mês aberto na tela. Avulsa segue o mês navegado. */
  const month = kind === "pacote"
    ? finSaleMonth(saleDay, state.finMonth || finMonthOf())
    : (state.finMonth || finMonthOf());
  const {errors, patch} = validateChargeDraft({
    kind,
    amount: document.getElementById("fin-new-amount")?.value,
    paid_amount: 0, due_day: "",
    description: document.getElementById("fin-new-desc")?.value ||
      (kind === "pacote" ? "Pacote de aulas" : "Cobrança avulsa"),
    sessions_total: document.getElementById("fin-new-sessions")?.value,
    starts_on: saleDay,
    valid_until: document.getElementById("fin-new-valid")?.value
  });
  if (errors.length) {
    state.finNotice = {kind: "error", text: errors.join(" ")};
    render(); return;
  }
  const row = {
    student_gest_id: file.gest_id, student_id: file.student_id || null,
    student_name: file.name, competence: `${month}-01`, kind,
    description: patch.description, amount: patch.amount, due_day: null,
    paid: false, paid_amount: 0, origin: "painel",
    sessions_total: kind === "pacote" ? patch.sessions_total : null,
    sessions_used: 0,
    starts_on: kind === "pacote" ? saleDay : null,
    valid_until: kind === "pacote" ? patch.valid_until : null,
    session_log: []
  };
  try {
    if (BACKEND) {
      const {error} = await sb.from("monthly_charges").insert(row);
      if (error) throw new Error(error.message);
    } else {
      demoDb.monthlyCharges.push({id: uid(), gest_id: null, paid_on: null,
        payment_method: null, notes: null, gest_synced_at: null,
        updated_at: new Date().toISOString(), ...row});
      saveDemoDb();
    }
    await finReload({kind: "ok",
      text: `${kind === "pacote" ? "Pacote" : "Cobrança"} de ${file.name} lançado em ${finMonthLabel(month)}.`});
  } catch (e) {
    state.finNotice = {kind: "error",
      text: `Não foi possível lançar: ${e.message || "tente de novo."}`};
    render();
  }
}
async function finSession(id, type) {
  const c = finCharges().find((x) => String(x.id) === String(id));
  if (!c) return;
  try {
    const patch = finApplySession(c, type, new Date().toISOString().slice(0, 10));
    const balance = finPackageBalance({...c, ...patch});
    await finSaveCharge(id, patch,
      `${c.student_name}: ${finSessionTypeLabel(type).toLowerCase()} registrada. Saldo: ${balance} aula(s).`);
  } catch (e) {
    state.finNotice = {kind: "error", text: e.message};
    render();
  }
}
async function finUndoSessionAction(id) {
  const c = finCharges().find((x) => String(x.id) === String(id));
  if (!c) return;
  try {
    const patch = finUndoSession(c);
    await finSaveCharge(id, patch,
      `${c.student_name}: última baixa desfeita. Saldo: ${finPackageBalance({...c, ...patch})} aula(s).`);
  } catch (e) {
    state.finNotice = {kind: "error", text: e.message};
    render();
  }
}
function finCurrentReport() {
  const sel = finReportSelection();
  return finReportData(finCharges(), sel.period, sel.year, sel.part);
}
async function finReportCopy() {
  const text = finReportSummaryText(finCurrentReport());
  try {
    await navigator.clipboard.writeText(text);
    state.finNotice = {kind: "ok", text: "Resumo do relatório copiado."};
  } catch (_) {
    state.finNotice = {kind: "error",
      text: "Não consegui copiar neste aparelho — use Baixar resumo."};
  }
  render();
}
function finReportDownload() {
  const data = finCurrentReport();
  const blob = new Blob([finReportSummaryText(data)],
    {type: "text/plain;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `relatorio-entradas-${data.period}-${state.finReportYear}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  state.finNotice = {kind: "ok", text: "Resumo do relatório baixado."};
  render();
}
async function finDeleteCharge(id) {
  const c = finCharges().find((x) => String(x.id) === String(id));
  if (!c || !confirm(`Excluir ${finKindLabel(c.kind).toLowerCase()} de ${c.student_name} (R$ ${fmtMoneyBR(c.amount)})?`)) return;
  try {
    if (BACKEND) {
      const {error} = await sb.from("monthly_charges").delete().eq("id", id);
      if (error) throw new Error(error.message);
    } else {
      demoDb.monthlyCharges = demoDb.monthlyCharges
        .filter((x) => String(x.id) !== String(id));
      saveDemoDb();
    }
    state.finEditingId = null;
    await finReload({kind: "ok", text: "Cobrança excluída."});
  } catch (e) {
    state.finNotice = {kind: "error",
      text: `Não foi possível excluir: ${e.message || "tente de novo."}`};
    render();
  }
}

async function exportChanges() {
  try {
    const since = exportSinceISO(state.exportRange, state.exportSinceDate);
    const payload = BACKEND
      ? await fetchExportData(sb, since)
      : buildExportPayload(
          filterChangedSince(demoDb.studentFiles || [], since),
          filterChangedSince(demoDb.assessmentReports || [], since),
          undefined,
          filterChangedSince(demoDb.monthlyCharges || [], since));
    const blob = new Blob([JSON.stringify(payload, null, 2)],
      {type: "application/json"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `alteracoes-treino-te-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    state.exportNotice =
      `Exportado: ${payload.student_files.length} ficha(s), ` +
      `${payload.assessment_reports.length} relatório(s) e ` +
      `${payload.monthly_charges.length} cobrança(s) alterados no período.`;
    render();
    toast("Alterações exportadas em JSON.");
  } catch (e) {
    state.exportNotice = `Não foi possível exportar: ${e.message || "tente de novo."}`;
    render();
  }
}

/* ---------- Eventos ---------- */
document.addEventListener("pointerdown", unlockAudio);
/* PDF/compartilhar do relatório: sempre a versão do aluno, mesmo
   gerando pelo painel. Sem biblioteca externa: documento A4 limpo
   aberto para imprimir/salvar como PDF; compartilhar usa a folha
   nativa quando o aparelho oferece. */
function findReportForPdf(reportId, source) {
  if (source === "admin") {
    const entry = currentAdminEntry();
    if (!entry || !state.adminData) return null;
    const rows = entryRows(entry, state.adminData.assessments)
      .sort((a, b) => String(b.assessed_on).localeCompare(String(a.assessed_on)));
    const normalized = rows.map((r, i) =>
      normalizeAssessment({...r, waist_hip_ratio: r.whr ?? r.waist_hip_ratio}, i));
    const report = entryRows(entry, state.adminData.assessmentReports)
      .find((r) => String(r.id) === String(reportId));
    return report ? { report: adminReportObject(report, rows, normalized),
      studentName: entry.name } : null;
  }
  const report = (state.assessments.data?.reports || [])
    .find((r) => String(r.id) === String(reportId));
  return report ? { report, studentName: state.portal?.student?.name || "" } : null;
}
async function generateReportPdf(reportId, source) {
  const found = findReportForPdf(reportId, source);
  if (!found) return toast("Relatório não encontrado. Atualiza a página e tenta de novo.");
  const html = buildStudentReportPdfHtml(found.report, {
    studentName: found.studentName, autoPrint: true,
    generatedLabel: `Gerado em ${new Date().toLocaleDateString("pt-BR")}`});
  const url = URL.createObjectURL(new Blob([html], {type: "text/html;charset=utf-8"}));
  const win = window.open(url, "_blank");
  if (win) {
    toast("Abri o relatório: na tela de impressão, escolhe “Salvar como PDF” ou compartilhar.");
    setTimeout(() => URL.revokeObjectURL(url), 120000);
    return;
  }
  /* Popup bloqueado (PWA): imprime por iframe oculto na própria tela. */
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;z-index:200;background:#fff";
  frame.title = "Relatório do aluno para salvar em PDF";
  frame.srcdoc = html;
  document.body.appendChild(frame);
  toast("Na tela de impressão, escolhe “Salvar como PDF”.");
  setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 120000);
}
async function shareReport(reportId, source) {
  const found = findReportForPdf(reportId, source);
  if (!found) return toast("Relatório não encontrado. Atualiza a página e tenta de novo.");
  const text = studentReportShareText(found.report, found.studentName);
  if (navigator.share) {
    try {
      await navigator.share({title: found.report.title || "Relatório de avaliação", text});
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast("Resumo do relatório copiado. Para o arquivo, usa “Gerar PDF do relatório”.");
  } catch (_) {
    toast("Compartilhar não está disponível neste aparelho. Usa “Gerar PDF do relatório”.");
  }
}

// Sair para o YouTube (ou fechar a página) não apaga o progresso:
// a sessão atual é persistida e restaurada ao voltar.
window.addEventListener("pagehide", () => { try { saveCurrentSession(); } catch (_) {} });

/* Arrastar no Prescrever pela alça ⋮⋮ (toque e mouse): a unidade
   segue o dedo — card avulso ou bloco de grupo inteiro —, as demais
   mostram onde vai soltar e a ordem só muda no rascunho ao soltar.
   Botões ↑/↓ são a alternativa sem arrastar. */
document.addEventListener("pointerdown", (event) => {
  const handle = event.target.closest?.("[data-presc-drag]");
  if (!handle || !state.prescDraft) return;
  const card = handle.closest("[data-presc-unit]");
  const list = document.getElementById("presc-list");
  if (!card || !list) return;
  event.preventDefault();
  const cards = $$("[data-presc-unit]", list);
  const from = cards.indexOf(card);
  const startY = event.clientY;
  const rects = cards.map((c) => c.getBoundingClientRect());
  let to = from;
  card.classList.add("presc-dragging");
  handle.setPointerCapture?.(event.pointerId);
  const move = (ev) => {
    const dy = ev.clientY - startY;
    card.style.transform = `translateY(${dy}px) rotate(-1deg)`;
    const mid = rects[from].top + rects[from].height / 2 + dy;
    to = rects.findIndex((r, i) => i !== from &&
      mid >= r.top && mid <= r.bottom);
    if (to < 0) to = mid < rects[0].top ? 0 : cards.length - 1;
    cards.forEach((c, i) => c.classList.toggle("presc-drop-target",
      i === to && to !== from));
  };
  const up = () => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", up);
    handle.removeEventListener("pointercancel", up);
    card.classList.remove("presc-dragging");
    card.style.transform = "";
    if (to !== from) {
      state.prescDraft.items =
        tePrescMoveUnit(state.prescDraft.items, from, to);
      state.prescDraft.dirty = true;
    }
    render();
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up);
  handle.addEventListener("pointercancel", up);
});

document.addEventListener("click", async (event) => {
  unlockAudio();
  const el = event.target.closest("[data-action]");
  if (!el) return;
  const action = el.dataset.action;

  try {
    if (action === "open-video") {
      // Só salva a sessão antes de sair para o YouTube; NÃO intercepta
      // nem previne a navegação da âncora (target="_top").
      saveCurrentSession();
    }
    else if (action === "install-app") await installApp();
    else if (action === "student-login") await studentLogin();
    else if (action === "student-logout") {
      state.portal = null; state.accessCode = ""; state.session = null; state.summary = null; state.gamification = {status: "idle", data: null};
      state.studentTab = "capa";
      state.myData = {status: "idle", current: null, pending: null, draft: null, busy: false, notice: null};
      state.assessments = {status: "idle", data: null, error: ""};
      state.assessmentMetric = "weight";
      clearRest();
      state.loadDrafts = {};
      forgetAccessCode(); saveCurrentSession(); render();
    }
    else if (action === "set-student-tab") {
      state.studentTab = ["capa","treino","dados","avaliacoes"].includes(el.dataset.tab)
        ? el.dataset.tab : "capa";
      render();
      if (state.studentTab === "avaliacoes") await loadAssessments();
      if (state.studentTab === "dados" && state.myData.status === "idle") await loadMyData();
    }
    else if (action === "set-assessment-metric") {
      state.assessmentMetric = el.dataset.metric || "weight";
      render();
    }
    else if (action === "retry-assessments") await loadAssessments(true);
    else if (action === "profile-submit") await submitProfileChange();
    else if (action === "profile-decide")
      await decideProfileRequest(el.dataset.id, el.dataset.approve === "1");
    else if (action === "generate-report-pdf") {
      await generateReportPdf(el.dataset.reportId, el.dataset.source);
    }
    else if (action === "share-report") {
      await shareReport(el.dataset.reportId, el.dataset.source);
    }
    else if (action === "select-workout") {
      if (state.session && state.session.workoutId !== el.dataset.id) {
        toast("Finalize ou descarte a sessão atual antes de trocar de treino.");
      } else {
        state.selectedWorkoutId = el.dataset.id; state.summary = null; render();
        /* Trocou de treino na linha do início: volta ao
           primeiro card inteiro do treino escolhido. */
        document.querySelector(".exercise-blocks")
          ?.scrollIntoView({block: "start"});
      }
    }
    else if (action === "pause-session") {
      state.session.pausedAt = Date.now(); saveCurrentSession(); render();
    }
    else if (action === "resume-session") {
      state.session.pausedTotalMs += Date.now() - state.session.pausedAt;
      state.session.pausedAt = null; saveCurrentSession(); render();
    }
    else if (action === "discard-session") {
      if (confirm("Descartar a sessão atual neste aparelho? Séries já gravadas no banco não são apagadas automaticamente.")) {
        state.session = null; clearRest(); saveCurrentSession(); render();
      }
    }
    else if (action === "load-step") {
      const weId = el.dataset.we;
      const input = $(`[data-load-input="${weId}"]`);
      const next = Math.max(0, (num(input.value,0) || 0) + Number(el.dataset.step));
      input.value = String(next).replace(".",",");
      state.loadDrafts[weId] = next;
      if (state.session) { state.session.loads[weId] = next; saveCurrentSession(); }
    }
    else if (action === "start-set") {
      /* Destrava o áudio já neste toque (exigência do navegador móvel),
         para os três bipes do fim do intervalo saírem. */
      unlockAudio();
      if (restLocked()) {
        return toast(`Intervalo contando: faltam ${restRemaining()}s. Aguarde o sinal para iniciar a próxima série.`);
      }
      const tappedAtEpoch = Date.now();
      const workout = currentWorkout();
      const ex = workout?.exercises.find(e=>e.id===el.dataset.we);
      if (!ex) return toast("Exercício não encontrado neste treino.");
      if (state.session && state.session.workoutId !== workout.id) {
        return toast("Finalize ou descarte a sessão atual antes de trocar de treino.");
      }
      if (state.session?.pausedAt) return toast("Continue a sessão para iniciar a série.");
      if (state.session?.pendingRpe) return toast("Responda o esforço da última série para continuar.");
      const progress = exerciseSetProgress(ex);
      if (progress.runningNumber) return toast(`Conclua a série ${progress.runningNumber} antes de iniciar outra.`);
      if (!progress.nextNumber) return toast("Todas as séries deste exercício já foram concluídas.");
      /* Primeiro toque: a sessão começa sozinha, em segundo plano, no
         mesmo instante em que a primeira série começa. */
      if (!state.session && !(await startSession(tappedAtEpoch))) return;
      const n = progress.nextNumber;
      state.session.sets[setKey(ex.id,n)] = {...getSetState(ex.id,n),
        status:"running",startedAtEpoch:tappedAtEpoch,duration_seconds:null,rpe:null};
      /* Chegou ao exercício que o bloco indicou: o destaque sai. */
      if (state.session.focusWeId === ex.id) state.session.focusWeId = null;
      saveCurrentSession(); render();
    }
    else if (action === "finish-set") {
      if (!state.session) return toast("Inicie uma série primeiro.");
      const workout = currentWorkout();
      const exIndex = workout?.exercises.findIndex(e=>e.id===el.dataset.we) ?? -1;
      const ex = workout?.exercises[exIndex];
      if (!ex) return toast("Exercício não encontrado neste treino.");
      const progress = exerciseSetProgress(ex);
      const n = progress.runningNumber;
      if (!n) return toast("Nenhuma série deste exercício está em andamento.");
      const st = getSetState(ex.id,n);
      const duration = Math.max(0, Math.round((Date.now() - st.startedAtEpoch) / 1000));
      state.session.sets[setKey(ex.id,n)] = {...st,status:"done",duration_seconds:duration,rpe:null};
      state.session.pendingRpe = {weId:ex.id,setNumber:n,exerciseName:ex.name,reps:monPrescribedReps(ex.reps)};
      /* Fora de bloco, fluxo atual: o descanso começa ao concluir.
         No bloco (BI-SET/TRI-SET/GRUPO) não há descanso entre os
         exercícios: depois da PSE a tela vai direto ao próximo dele, e
         o descanso único do bloco só conta ao fechar a volta/bloco
         (ver set-rpe/nextAfterRpe), por inteiro e sem pular. */
      if (!blockFor(workout.exercises, exIndex)) startRest(Number(ex.rest_seconds || 0));
      saveCurrentSession(); render();
      await persistSet(ex.id,n);
    }
    else if (action === "cancel-set") {
      if (!state.session) return toast("Inicie a sessão primeiro.");
      const ex = currentWorkout()?.exercises.find(e=>e.id===el.dataset.we);
      if (!ex) return toast("Exercício não encontrado neste treino.");
      const n = exerciseSetProgress(ex).runningNumber;
      if (!n) return toast("Nenhuma série deste exercício está em andamento.");
      delete state.session.sets[setKey(ex.id,n)];
      saveCurrentSession(); render();
      toast(`Série ${n} cancelada.`);
    }
    else if (action === "adjust-rpe") {
      if (!state.session) return toast("Inicie a sessão primeiro.");
      if (state.session.pendingRpe) return toast("Responda o esforço da última série para continuar.");
      const ex = currentWorkout()?.exercises.find(e=>e.id===el.dataset.we);
      const n = Number(el.dataset.set);
      if (!ex || getSetState(el.dataset.we,n).status !== "done")
        return toast("Essa série não está concluída.");
      state.session.pendingRpe = {weId:ex.id,setNumber:n,exerciseName:ex.name,adjusting:true,reps:getSetState(ex.id,n).reps_done ?? monPrescribedReps(ex.reps)};
      saveCurrentSession(); render();
    }
    else if (action === "close-rpe") {
      if (state.session?.pendingRpe?.adjusting) {
        state.session.pendingRpe = null;
        saveCurrentSession(); render();
      }
    }
    else if (action === "undo-set") {
      if (!state.session) return toast("Inicie a sessão primeiro.");
      if (state.session.pendingRpe) return toast("Responda o esforço da última série para continuar.");
      const ex = currentWorkout()?.exercises.find(e=>e.id===el.dataset.we);
      const n = Number(el.dataset.set);
      if (!ex || getSetState(el.dataset.we,n).status !== "done")
        return toast("Essa série não está concluída.");
      if (exerciseSetProgress(ex).runningNumber)
        return toast("Conclua ou cancele a série em andamento antes de desfazer.");
      await deletePersistedSet(ex.id,n);
      delete state.session.sets[setKey(ex.id,n)];
      saveCurrentSession(); render();
      toast(`Série ${n} desfeita.`);
    }
    else if (action === "set-rpe") {
      if (!state.session) return toast("Inicie uma série primeiro.");
      const weId = el.dataset.we, n = Number(el.dataset.set);
      const st = getSetState(weId,n);
      const adjusting = Boolean(state.session.pendingRpe?.adjusting);
      const repsRaw = document.querySelector("#set-reps")?.value ?? "";
      const repsDone = repsRaw === "" ? null
        : Math.min(200, Math.max(0, Math.round(Number(repsRaw) || 0)));
      state.session.sets[setKey(weId,n)] = {...st,rpe:Number(el.dataset.value),reps_done:repsDone};
      state.session.pendingRpe = null;
      /* Fluxo automático do bloco (BI-SET/TRI-SET/GRUPO): classificada
         a PSE, a tela vai sozinha ao próximo exercício do bloco, sem
         descanso entre eles; ao fechar a volta/bloco, o descanso único
         do bloco conta sem liberar o próximo início antes do sinal.
         Ajuste de esforço e exercícios fora de bloco ficam onde estão. */
      const workout = currentWorkout();
      const doneCounts = Object.fromEntries((workout?.exercises || [])
        .map(e => [e.id, exerciseSetProgress(e).doneCount]));
      const decision = nextAfterRpe(workout?.exercises || [], doneCounts, weId, {adjusting});
      let message = "Série registrada.";
      const decisionTarget = workout?.exercises.find(e => e.id === decision.targetId);
      if (decision.applyRest) {
        if (decision.restSeconds > 0) {
          startRest(decision.restSeconds, {
            lock: decision.inBlock,
            targetName: decisionTarget?.name || null
          });
        } else clearRest();
      }
      if (decision.inBlock) {
        state.session.focusWeId = decision.targetId;
        const target = workout.exercises.find(e => e.id === decision.targetId);
        if (target && decision.type !== "stay") {
          const targetProgress = exerciseSetProgress(target);
          const nextSet = Math.min(targetProgress.doneCount + 1, targetProgress.total);
          const restPart = decision.restSeconds > 0
            ? `Descanso do bloco de ${fmtTime(decision.restSeconds)} contando. `
            : decision.type === "block-next"
              ? "Sem descanso — direto para o próximo do bloco. " : "";
          message = decision.type === "advance"
            ? `${decision.blockLabel} concluído. ${restPart}Próximo: ${target.name} — série ${nextSet} de ${targetProgress.total}.`
            : `${restPart}Agora: ${target.name} — série ${nextSet} de ${targetProgress.total}.`;
        } else if (decision.type === "advance") {
          message = `${decision.blockLabel} concluído.` +
            (decision.restSeconds > 0
              ? ` Descanso do bloco de ${fmtTime(decision.restSeconds)} contando.`
              : "");
        } else if (decision.reason === "block-partners-complete" &&
                   decision.restSeconds > 0) {
          message = `Descanso do bloco de ${fmtTime(decision.restSeconds)} contando. Próxima série aqui mesmo.`;
        }
      }
      saveCurrentSession(); render();
      if (decision.inBlock && decision.targetId && decision.targetId !== weId) {
        scrollToExercise(decision.targetId);
      } else if (decision.type === "advance" && !decision.targetId) {
        scrollToFinishCard();
      }
      if (st.status === "done") await persistSet(weId,n);
      toast(message);
    }
    else if (action === "recovery-item") {
      state.recovery.draft[el.dataset.key] = Number(el.dataset.value);
      state.recovery.comment =
        document.querySelector("#recovery-comment")?.value || "";
      render();
    }
    else if (action === "recovery-submit") await submitRecovery();
    else if (action === "recovery-postpone") {
      state.recovery.comment =
        document.querySelector("#recovery-comment")?.value || "";
      state.recovery.snoozeDay = gamDayKey(new Date().toISOString());
      try { localStorage.setItem(recoverySnoozeKey(), state.recovery.snoozeDay); }
      catch (_) {}
      render();
      toast("Beleza, te lembro amanhã.");
    }
    else if (action === "reps-step") {
      const input = document.querySelector("#set-reps");
      if (input) {
        const cur = Number(input.value) || 0;
        input.value = Math.min(200, Math.max(0, cur + Number(el.dataset.step || 0)));
      }
    }
    else if (action === "session-rpe") {
      if (!state.session) return toast("Inicie uma série primeiro.");
      state.session.sessionRpe = Number(el.dataset.value);
      saveCurrentSession(); render();
    }
    else if (action === "finish-session") await finishSession();
    else if (action === "skip-rest") {
      if (restLocked()) return toast(`Intervalo contando: faltam ${restRemaining()}s. Ele não pode ser pulado.`);
      clearRest(); saveCurrentSession(); render();
    }
    else if (action === "zoom-gif") {
      const modal = document.createElement("div");
      modal.className = "modal-back";
      modal.innerHTML = `<div class="modal"><div class="row spread"><h3>${esc(el.dataset.name)}</h3><button class="btn ghost small">Fechar</button></div><img src="${esc(el.dataset.src)}" alt=""></div>`;
      modal.addEventListener("click",()=>modal.remove());
      document.body.appendChild(modal);
    }
    else if (action === "recovery-save") await submitRecoveryPassword();
    else if (action === "admin-login" || action === "admin-demo-login") await adminLogin();
    else if (action === "admin-forgot") await adminForgotPassword();
    else if (action === "view-code") await viewStudentCode(el.dataset.id);
    else if (action === "copy-code") {
      try { await navigator.clipboard.writeText(state.viewedCode?.code || ""); toast("Código copiado."); }
      catch { toast("Não consegui copiar; selecione o código na tela."); }
    }
    else if (action === "admin-logout") {
      if (BACKEND) await sb.auth.signOut();
      state.adminUser = null; state.adminDemo = false; state.adminData = null;
      state.selectedEntryKey = null; state.draftKey = null;
      state.cadastroDraft = null; state.anamDraft = null;
      state.fileNotice = null; state.exportNotice = ""; render();
    }
    else if (action === "select-student") {
      state.selectedEntryKey = el.dataset.key;
      state.selectedAdminWorkoutId = null; state.generatedCode = ""; state.viewedCode = null;
      state.fileNotice = null; state.draftKey = null;
      if (state.adminTab === "treino") state.adminTab = "cadastro";
      render();
      requestAnimationFrame(() => {
        if (window.innerWidth <= 860) {
          document.getElementById("admin-ficha")
            ?.scrollIntoView?.({behavior:"smooth",block:"start"});
        }
      });
    }
    else if (action === "admin-filter") { state.adminFilter = el.dataset.filter; render(); }
    else if (action === "admin-tab") { state.adminTab = el.dataset.tab; render(); }
    else if (action === "toggle-entry") {
      const entry = adminEntries().find((e) => e.key === el.dataset.key);
      if (entry) await toggleEntryActive(entry);
    }
    else if (action === "toggle-cadastro-active") {
      currentAdminEntry();
      state.cadastroDraft.active = !state.cadastroDraft.active;
      state.cadastroDirty = true; render();
    }
    else if (action === "save-cadastro") await saveCadastro();
    else if (action === "save-anamnese") await saveAnamnese();
    else if (action === "anam-section") { state.anamSection = el.dataset.section; render(); }
    else if (action === "anam-yesno") {
      currentAdminEntry();
      const path = el.dataset.path;
      const value = el.dataset.value === "true";
      if (path.startsWith("parq:")) {
        const i = Number(path.slice(5));
        state.anamDraft.parq[i] = state.anamDraft.parq[i] === value ? null : value;
        if (state.anamDraft.parq[i] !== null && !state.anamDraft.parqDate) {
          state.anamDraft.parqDate = new Date().toISOString().slice(0, 10);
        }
      } else {
        const current = getDraftPath(state.anamDraft.data, path);
        setDraftPath(state.anamDraft.data, path, current === value ? null : value);
        if (path === "diabetes.has") {
          const has = getDraftPath(state.anamDraft.data, path);
          if (has === false) state.anamDraft.data.diabetesType1 = false;
          else if (has === null) state.anamDraft.data.diabetesType1 = null;
        }
      }
      state.anamDirty = true; render();
    }
    else if (action === "anam-subtype") {
      currentAdminEntry();
      const list = state.anamDraft.data.psychiatric.subtypes;
      const code = el.dataset.code;
      state.anamDraft.data.psychiatric.subtypes = list.includes(code)
        ? list.filter((c) => c !== code) : [...list, code];
      state.anamDirty = true; render();
    }
    else if (action === "anam-activity") {
      currentAdminEntry();
      const level = el.dataset.level;
      state.anamDraft.data.activityLevel =
        state.anamDraft.data.activityLevel === level ? "" : level;
      state.anamDirty = true; render();
    }
    else if (action === "create-report") await createReport();
    else if (action === "save-report") await saveReport(el.dataset.id);
    else if (action === "toggle-report-approved") await saveReport(el.dataset.id, true);
    else if (action === "toggle-assessment-shared") await toggleShared("assessment", el.dataset.id);
    else if (action === "toggle-photo-shared") await toggleShared("photo", el.dataset.id);
    else if (action === "export-changes") await exportChanges();
    else if (action === "admin-area") { state.adminArea = el.dataset.area; state.finNotice = null; render(); }
    else if (action === "fin-month") {
      state.finMonth = finShiftMonth(state.finMonth || finMonthOf(), Number(el.dataset.delta));
      state.finEditingId = null; state.finNotice = null; render();
    }
    else if (action === "fin-filter") { state.finFilter = el.dataset.filter; render(); }
    else if (action === "fin-view") {
      state.finView = el.dataset.view; state.finNotice = null; render();
    }
    else if (action === "fin-report-period") {
      const baseMonth = state.finMonth || finMonthOf();
      state.finReportPeriod = el.dataset.period;
      if (!state.finReportYear) {
        state.finReportYear = Number(baseMonth.slice(0, 4));
      }
      state.finReportPart = finReportPartFor(state.finReportPeriod,
        state.finReportMonth || baseMonth);
      state.finNotice = null; render();
    }
    else if (action === "fin-report-year") {
      const sel = finReportSelection();
      state.finReportYear = Math.max(2027,
        sel.year + Number(el.dataset.delta));
      state.finReportMonth = null; state.finNotice = null; render();
    }
    else if (action === "fin-report-part") {
      state.finReportPart = Number(el.dataset.part);
      state.finReportMonth = null; state.finNotice = null; render();
    }
    else if (action === "fin-report-month") {
      state.finReportMonth = el.dataset.month; render();
    }
    else if (action === "fin-report-copy") await finReportCopy();
    else if (action === "fin-report-download") finReportDownload();
    else if (action === "fin-toggle-paid") await finTogglePaid(el.dataset.id);
    else if (action === "fin-edit") {
      state.finEditingId = state.finEditingId === el.dataset.id || !el.dataset.id
        ? null : el.dataset.id;
      render();
    }
    else if (action === "fin-save") await finSaveEditor(el.dataset.id);
    else if (action === "fin-generate") await finGenerateMonth();
    else if (action === "fin-preset") finApplyPreset(el.dataset.sessions);
    else if (action === "fin-create") await finCreateCharge();
    else if (action === "fin-session") await finSession(el.dataset.id, el.dataset.type);
    else if (action === "fin-undo-session") await finUndoSessionAction(el.dataset.id);
    else if (action === "fin-delete") await finDeleteCharge(el.dataset.id);
    else if (action === "form-copy-link") {
      try { await navigator.clipboard.writeText(FORM_PUBLIC_LINK);
        toast("Link copiado."); } catch { toast("Copie o link mostrado na tela."); }
    }
    else if (action === "form-select") {
      state.selectedSubmissionId = el.dataset.id;
      state.formChecked = null; state.formLinkGestId = null; render();
    }
    else if (action === "form-approve-new") await formApprove("novo");
    else if (action === "form-approve-link") await formApprove("vincular");
    else if (action === "form-discard") await formDiscard();
    else if (action === "form-cleanup") await formCleanup();
    else if (action === "presc-create-workout") {
      const studentId = state.prescStudentId;
      const count = state.adminData.workouts
        .filter((w) => w.student_id === studentId).length;
      const row = {id: uid(), student_id: studentId,
        name: `Treino ${String.fromCharCode(65 + count)}`, title: "",
        active: true, sort_order: count + 1};
      if (BACKEND) {
        const {data, error} = await sb.from("workouts")
          .insert(row).select().single();
        if (error) throw error;
        state.prescWorkoutId = data.id;
      } else {
        demoDb.workouts.push(row); saveDemoDb();
        state.prescWorkoutId = row.id;
      }
      state.prescDraft = null;
      await refreshAdmin("Treino criado — adicione os exercícios nos cards.");
    }
    else if (action === "open-prescrever") {
      openPrescrever(el.dataset.studentId, el.dataset.workoutId || null);
    }
    else if (action === "presc-move") {
      const draft = state.prescDraft; if (!draft) return;
      const from = draft.items.findIndex((it) => it.key === el.dataset.key);
      if (from < 0) return;
      const dir = parseInt(el.dataset.dir, 10);
      const {unit, unitIndex} = tePrescUnitAt(draft.items, from);
      /* Subcard reordena só dentro do grupo; avulso move como unidade
         (nunca parte um grupo ao passar por ele). */
      draft.items = unit?.type === "group"
        ? tePrescMoveWithinGroup(draft.items, from, dir)
        : tePrescMoveUnit(draft.items, unitIndex, unitIndex + dir);
      draft.dirty = true; render();
    }
    else if (action === "presc-move-unit") {
      const draft = state.prescDraft; if (!draft) return;
      const from = draft.items.findIndex((it) => it.key === el.dataset.key);
      if (from < 0) return;
      const {unitIndex} = tePrescUnitAt(draft.items, from);
      draft.items = tePrescMoveUnit(draft.items, unitIndex,
        unitIndex + parseInt(el.dataset.dir, 10));
      draft.dirty = true; render();
    }
    else if (action === "presc-group-next") {
      const draft = state.prescDraft; if (!draft) return;
      const from = draft.items.findIndex((it) => it.key === el.dataset.key);
      if (from < 0) return;
      draft.items = tePrescGroupWithNext(draft.items, from);
      draft.dirty = true; render();
      const {unit} = tePrescUnitAt(draft.items, from);
      toast(unit?.type === "group"
        ? `${unit.label} montado no rascunho — sem descanso entre eles; descanso único no rodapé do bloco. Só vale ao aprovar.`
        : "Agrupado no rascunho. Só vale ao aprovar e salvar.");
    }
    else if (action === "presc-ungroup") {
      const draft = state.prescDraft; if (!draft) return;
      const from = draft.items.findIndex((it) => it.key === el.dataset.key);
      if (from < 0) return;
      draft.items = tePrescUngroup(draft.items, from);
      draft.dirty = true;
      state.prescGroupAddKey = null; state.prescGroupAddSearch = "";
      render();
      toast("Grupo desfeito no rascunho — exercícios avulsos, cada um com seu descanso. Só vale ao aprovar.");
    }
    else if (action === "presc-leave-group") {
      const draft = state.prescDraft; if (!draft) return;
      const from = draft.items.findIndex((it) => it.key === el.dataset.key);
      if (from < 0) return;
      const name = prescExercise(draft.items[from].exercise_id).name ||
        "Exercício";
      const {unit} = tePrescUnitAt(draft.items, from);
      draft.items = tePrescLeaveGroup(draft.items, from);
      draft.dirty = true; render();
      toast(unit?.size === 2
        ? `${name} saiu do grupo no rascunho e o par foi desfeito. Só vale ao aprovar.`
        : `${name} saiu do grupo no rascunho e ficou logo depois do bloco. Só vale ao aprovar.`);
    }
    else if (action === "presc-group-add-toggle") {
      state.prescGroupAddKey = state.prescGroupAddKey === el.dataset.key
        ? null : el.dataset.key;
      state.prescGroupAddSearch = ""; render();
    }
    else if (action === "presc-add-to-group") {
      const draft = state.prescDraft; if (!draft) return;
      const from = draft.items
        .findIndex((it) => it.key === el.dataset.groupKey);
      const ex = prescExercise(el.dataset.id);
      if (from < 0 || !ex.id) return;
      const last = prescLastLoads(draft.studentId)[ex.id];
      draft.items = tePrescInsertIntoGroup(draft.items, from,
        tePrescNewItem(ex, last));
      draft.dirty = true;
      state.prescGroupAddKey = null; state.prescGroupAddSearch = "";
      render();
      toast(last === undefined || last === null
        ? "Adicionado ao grupo no rascunho — carga em branco."
        : `Adicionado ao grupo no rascunho — última carga: ${last} kg.`);
    }
    else if (action === "presc-swap") {
      state.prescSwapKey = state.prescSwapKey === el.dataset.key
        ? null : el.dataset.key;
      state.prescSwapSearch = ""; render();
    }
    else if (action === "presc-swap-pick") {
      const draft = state.prescDraft; if (!draft) return;
      const idx = draft.items.findIndex((it) => it.key === el.dataset.key);
      const ex = prescExercise(el.dataset.id);
      if (idx < 0 || !ex.id) return;
      const last = prescLastLoads(draft.studentId)[ex.id];
      const group = prescGroupInfoFor(draft.items, idx);
      /* Trocar mantém dose, posição e grupo (tePrescSwapItem só muda
         o exercício e a carga pela regra branco/última). */
      draft.items[idx] = tePrescSwapItem(draft.items[idx], ex, last);
      draft.dirty = true; state.prescSwapKey = null;
      state.prescSwapSearch = ""; render();
      toast((last === undefined || last === null
        ? "Exercício trocado — carga em branco até preencher."
        : `Exercício trocado — última carga mantida: ${last} kg.`) +
        (group ? ` Continua no ${group.label}, na mesma posição.` : ""));
    }
    else if (action === "presc-edit") {
      state.prescEditingKey = state.prescEditingKey === el.dataset.key
        ? null : el.dataset.key;
      render();
    }
    else if (action === "presc-remove") {
      const draft = state.prescDraft; if (!draft) return;
      const it = draft.items.find((x) => x.key === el.dataset.key);
      if (!it) return;
      if (!confirm(`Remover ${prescExercise(it.exercise_id).name || "este exercício"} do rascunho? Só vale ao aprovar e salvar.`)) return;
      draft.items = tePrescRemoveItem(draft.items,
        draft.items.findIndex((x) => x.key === it.key));
      draft.dirty = true;
      if (state.prescSwapKey === it.key) state.prescSwapKey = null;
      if (state.prescEditingKey === it.key) state.prescEditingKey = null;
      render();
    }
    else if (action === "presc-add") {
      const draft = state.prescDraft; if (!draft) return;
      const ex = prescExercise(el.dataset.id);
      if (!ex.id) return;
      const last = prescLastLoads(draft.studentId)[ex.id];
      draft.items.push(tePrescNewItem(ex, last));
      draft.dirty = true; render();
      toast(last === undefined || last === null
        ? "Adicionado ao rascunho — carga em branco."
        : `Adicionado ao rascunho — última carga: ${last} kg.`);
    }
    else if (action === "presc-discard") {
      if (!confirm("Descartar as alterações do rascunho?")) return;
      state.prescDraft = null; state.prescSwapKey = null;
      state.prescEditingKey = null; state.prescGroupAddKey = null;
      state.prescGroupAddSearch = ""; render();
    }
    else if (action === "presc-approve") await prescApprove();
    else if (action === "create-student") await createStudent();
    else if (action === "rotate-code") await rotateCode(el.dataset.id);
    else if (action === "toggle-student") {
      const s = state.adminData.students.find(x=>x.id===el.dataset.id);
      await updateTable("students",s.id,{active:!s.active},demoDb?.students || []);
      await refreshAdmin(s.active ? "Aluno desativado." : "Aluno ativado.");
    }
    else if (action === "select-admin-workout") { state.selectedAdminWorkoutId = el.dataset.id; render(); }
    else if (action === "create-workout") {
      const studentId = state.selectedStudentId;
      const count = state.adminData.workouts.filter(w=>w.student_id===studentId).length;
      const row = {id:uid(),student_id:studentId,name:`Treino ${String.fromCharCode(65+count)}`,title:"",active:true,sort_order:count+1};
      if (BACKEND) {
        const {data,error} = await sb.from("workouts").insert(row).select().single();
        if (error) throw error; state.selectedAdminWorkoutId = data.id;
      } else {
        demoDb.workouts.push(row); saveDemoDb(); state.selectedAdminWorkoutId = row.id;
      }
      await refreshAdmin("Treino criado.");
    }
    else if (action === "add-workout-exercise") {
      const exerciseId = el.dataset.id || $("#library-exercise")?.value;
      if (!exerciseId) return toast("Selecione um exercício.");
      const count = state.adminData.workoutExercises.filter(we=>we.workout_id===state.selectedAdminWorkoutId).length;
      const row = {id:uid(),workout_id:state.selectedAdminWorkoutId,exercise_id:exerciseId,
        sets:3,reps:"8-12",prescribed_load_kg:null,rest_seconds:90,sort_order:count+1,notes:null,biset_group:null};
      if (BACKEND) {
        const {error} = await sb.from("workout_exercises").insert(row);
        if (error) throw error;
      } else { demoDb.workoutExercises.push(row); saveDemoDb(); }
      await refreshAdmin("Exercício adicionado ao treino.");
    }
    else if (action === "remove-workout-exercise") {
      if (!confirm("Remover este exercício do treino?")) return;
      if (BACKEND) {
        const {error} = await sb.from("workout_exercises").delete().eq("id",el.dataset.id);
        if (error) throw error;
      } else {
        demoDb.workoutExercises = demoDb.workoutExercises.filter(we=>we.id!==el.dataset.id);
        saveDemoDb();
      }
      await refreshAdmin("Exercício removido.");
    }
    else if (action === "create-exercise") {
      const row = {
        id:uid(),name:$("#new-ex-name").value.trim().toUpperCase(),
        muscle_group:$("#new-ex-group").value.trim().toUpperCase(),
        gif_url:$("#new-ex-gif").value.trim() || null,
        video_url:$("#new-ex-video").value.trim() || null
      };
      if (!row.name || !row.muscle_group) return toast("Informe nome e grupo do exercício.");
      if (BACKEND) {
        const {error} = await sb.from("exercises").insert(row);
        if (error) throw error;
      } else { demoDb.exercises.push(row); saveDemoDb(); }
      await refreshAdmin("Exercício cadastrado.");
    }
  } catch (e) {
    toast(e.message || "Algo deu errado.");
  }
});

document.addEventListener("change", async (event) => {
  const el = event.target;
  try {
    if (el.id === "presc-student" || el.id === "presc-workout") {
      if (state.prescDraft?.dirty &&
          !confirm("Rascunho com alterações não salvas. Trocar e descartar?")) {
        render(); return;
      }
      if (el.id === "presc-student") {
        state.prescStudentId = el.value; state.prescWorkoutId = null;
      } else state.prescWorkoutId = el.value;
      state.prescDraft = null; state.prescSwapKey = null;
      state.prescEditingKey = null; state.prescGroupAddKey = null;
      state.prescGroupAddSearch = ""; render();
    }
    else if (el.matches("[data-presc-block-rest]")) {
      /* Descanso do bloco: grava no último exercício dele, sem render
         (Tab não perde o foco) e sem salvar — só no Aprovar. */
      const it = state.prescDraft?.items
        .find((x) => x.key === el.dataset.key);
      if (it) { it.rest_seconds = el.value;
        state.prescDraft.dirty = true; prescSyncDoseUi(it); }
    }
    else if (el.matches("[data-presc-field]")) {
      /* Sem render(): Tab precisa cair no próximo campo. O valor já
         entrou no rascunho pelo "input"; aqui só sincroniza a dose. */
      const it = state.prescDraft?.items
        .find((x) => x.key === el.dataset.key);
      if (it) { it[el.dataset.prescField] = el.value;
        state.prescDraft.dirty = true; prescSyncDoseUi(it); }
    }
    else     if (el.id === "form-link-student") {
      state.formLinkGestId = el.value || null; state.formChecked = null; render();
    }
    else if (el.matches("[data-form-check]")) {
      const sub = selectedSubmission();
      const entry = adminEntries().find((e) =>
        String(e.gestId) === String(state.formLinkGestId));
      if (sub && entry?.file && !state.formChecked) {
        state.formChecked = Object.fromEntries(
          formDePara(sub.payload, entry.file).rows.map((r) => [r.key, r.checked]));
      }
      if (state.formChecked) state.formChecked[el.dataset.formCheck] = el.checked;
    }
    else if (el.id === "library-group") { state.exerciseGroupFilter = el.value; state.libraryExerciseId = null; render(); }
    if (el.id === "library-exercise") { state.libraryExerciseId = el.value; render(); }
    else if (el.id === "export-range") { state.exportRange = el.value; render(); }
    else if (el.matches("[data-cadastro-field]")) {
      currentAdminEntry();
      state.cadastroDraft[el.dataset.cadastroField] = el.value;
      state.cadastroDirty = true;
    }
    else if (el.matches("[data-load-input]")) {
      state.loadDrafts[el.dataset.loadInput] = num(el.value);
      if (state.session) {
        state.session.loads[el.dataset.loadInput] = num(el.value);
        saveCurrentSession();
      }
    }
    else if (el.matches("[data-workout-field]")) {
      const field = el.dataset.workoutField;
      let value = el.value;
      if (field === "cardio_weekly_minutes") value = String(value).trim() === "" ? null : parseInt(value,10);
      else if (["microcycle_starts_on","microcycle_ends_on"].includes(field)) value = value || null;
      else if (["microcycle_name","objective","warmup","mobility"].includes(field)) value = String(value).trim() || null;
      await updateTable("workouts",state.selectedAdminWorkoutId,
        {[field]:value},demoDb?.workouts || []);
      await refreshAdmin("Treino atualizado.");
    }
    else if (el.matches("[data-we-field]")) {
      const field = el.dataset.weField;
      let value = el.value;
      if (["sets","rest_seconds","sort_order"].includes(field)) value = parseInt(value,10);
      if (field === "prescribed_load_kg") value = num(value);
      if (field === "biset_group") {
        value = String(value).trim() === "" ? null : parseInt(value,10);
        if (value !== null && (!Number.isInteger(value) || value < 1)) {
          toast("Grupo do bloco: use um número a partir de 1, igual nos exercícios seguidos do BI-SET/TRI-SET/GRUPO, ou deixe vazio. Para montar grupos, prefira o Prescrever.");
          await refreshAdmin();
          return;
        }
      }
      await updateTable("workout_exercises",el.dataset.id,{[field]:value},demoDb?.workoutExercises || []);
      await refreshAdmin("Exercício do treino atualizado.");
    }
  } catch (e) { toast(e.message || "Erro ao salvar."); }
});

document.addEventListener("input", (event) => {
  const el = event.target;
  if (el.matches?.("[data-presc-block-rest]")) {
    const it = state.prescDraft?.items.find((x) => x.key === el.dataset.key);
    if (it) { it.rest_seconds = el.value;
      state.prescDraft.dirty = true; prescSyncDoseUi(it); }
  }
  else if (el.matches?.("[data-presc-field]")) {
    const it = state.prescDraft?.items.find((x) => x.key === el.dataset.key);
    if (it) { it[el.dataset.prescField] = el.value;
      state.prescDraft.dirty = true; prescSyncDoseUi(it); }
  }
  else if (el.id === "presc-add-search") {
    state.prescAddSearch = el.value;
    const list = document.getElementById("presc-add-list");
    if (list) list.innerHTML = prescAddListHtml();
  }
  else if (el.id === "presc-swap-search") {
    state.prescSwapSearch = el.value;
    const it = state.prescDraft?.items
      .find((x) => x.key === state.prescSwapKey);
    const list = document.getElementById("presc-swap-list");
    if (list && it) list.innerHTML = prescSwapListHtml(it);
  }
  else if (el.id === "presc-group-add-search") {
    state.prescGroupAddSearch = el.value;
    const list = document.getElementById("presc-group-add-list");
    if (list && state.prescGroupAddKey)
      list.innerHTML = prescGroupAddListHtml(state.prescGroupAddKey);
  }
  else if (el.matches?.("[data-profile-field]")) {
    state.myData.draft = state.myData.draft || {};
    state.myData.draft[el.dataset.profileField] = el.value;
  }
  else   if (el.id === "session-comment" && state.session) {
    state.session.comment = el.value;
    saveCurrentSession();
  }
  else if (el.id === "admin-search") {
    state.adminSearch = el.value;
    /* Só a lista re-renderiza: o campo de busca não perde o foco. */
    const list = document.getElementById("admin-student-list");
    if (list) list.innerHTML = renderStudentListItems(adminEntries());
  }
  else if (el.id === "export-since") {
    state.exportSinceDate = el.value;
  }
  else if (el.matches?.("[data-cadastro-field]")) {
    currentAdminEntry();
    state.cadastroDraft[el.dataset.cadastroField] = el.value;
    state.cadastroDirty = true;
  }
  else if (el.matches?.("[data-anam-field]")) {
    currentAdminEntry();
    const path = el.dataset.anamField;
    if (el.dataset.anamNumber) {
      const n = parseDecimalBR(el.value);
      setDraftPath(state.anamDraft.data, path,
        n === null || Number.isNaN(n) ? null : n);
    } else {
      setDraftPath(state.anamDraft.data, path, el.value);
    }
    state.anamDirty = true;
  }
  else if (el.matches?.("[data-anam-text]")) {
    currentAdminEntry();
    state.anamDraft[el.dataset.anamText] = el.value;
    state.anamDirty = true;
  }
  else if (el.matches?.("[data-anam-parq-date]")) {
    currentAdminEntry();
    state.anamDraft.parqDate = el.value;
    state.anamDirty = true;
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.target.id === "access-code") studentLogin();
  if (event.key === "Enter" && event.target.id === "admin-password") adminLogin();
  if (event.key === "Enter" && event.target.id === "recovery-password-confirm") submitRecoveryPassword();
});

window.addEventListener("hashchange", async () => {
  if (state.route === "recovery" && !location.hash.startsWith("#/")) return;
  if (location.hash.startsWith("#/")) state.recovery = null;
  state.route = location.hash.startsWith("#/admin") ? "admin" : "aluno";
  if (state.route === "admin" && adminLoggedIn() && !state.adminData) {
    try { await loadAdminData(); } catch (e) { toast(e.message); }
  }
  render();
});

setInterval(() => {
  const rest = $("#rest-clock");
  if (rest && state.restEndsAt) {
    const remaining = restRemaining();
    rest.textContent = fmtTime(remaining);
    if (remaining <= 0) {
      const wasLocked = state.restLock;
      clearRest(); saveCurrentSession();
      beep(); render();
      toast(wasLocked ? "Intervalo terminou. Pode iniciar a próxima série!" : "Descanso terminou. Próxima série!");
    }
  }
}, 250);

(async function init() {
  if (BACKEND) {
    sb.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY" && state.route !== "recovery") {
        state.recovery = {status:"form",message:"",busy:false};
        state.route = "recovery";
        render();
      }
    });
    const {data} = await sb.auth.getSession();
    state.adminUser = data.session?.user || null;
    if (state.route === "admin" && state.adminUser) {
      try { await loadAdminData(); } catch (e) { toast(e.message); }
    }
  }
  render();
  registerServiceWorker();
  /* Aluno com código lembrado entra direto, sem digitar de novo.
     No painel (#/admin) e no link de recuperação, não entra sozinho. */
  if (state.route === "aluno" && state.accessCode && !state.portal) {
    await studentLogin(state.accessCode, {automatic: true});
  }
})();
