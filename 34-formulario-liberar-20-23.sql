-- TE Interativo — 34: liberar Formulários (migrações 20 + 23 juntas)
-- Preparado em 01/01/2027 a partir da captura do painel
-- ("Formulários ainda não liberados... rode as migrações 20 e 23").
--
-- Diagnóstico ao vivo (01/01/2027, só sondagens sem gravar nada):
--   * form_submit_public (23) JÁ existe e responde (honeypot ok);
--   * form_submissions existe e anon NÃO lê (permission denied);
--   * as RPCs admin da 20 (approve/discard/cleanup/create_invite)
--     e form_validate_code NÃO existem; no lugar há funções de uma
--     variante antiga (form_submit(p_payload,p_token),
--     form_validate_invite) que ficam intactas, sem uso;
--   * o painel logado falha ao ler form_submissions (é esse erro
--     que mostra o aviso) — falta grant/política authenticated
--     e/ou coluna (reviewed_at/approved_gest_id) da tabela antiga.
--
-- Este arquivo é idempotente e pode ser reexecutado: completa as
-- colunas que faltarem nas tabelas já existentes, reaplica a 20
-- inteira (tabelas, RLS admin-only, RPCs) e a 23 (envio sem
-- código). Não apaga submissão nenhuma. Rode inteiro, de uma vez,
-- no SQL Editor do projeto treino-aluno-te e confira a última
-- linha de conferência (esperado no comentário dela).

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- Colunas de migrações anteriores reafirmadas (idempotente), para
-- esta migração não depender de memória de ordem: students.gest_id/
-- modality (01) e assessment_photos.view (14a).
alter table public.students
  add column if not exists gest_id bigint,
  add column if not exists modality text;
create unique index if not exists students_gest_id_key
  on public.students (gest_id) where gest_id is not null;
alter table public.assessment_photos
  add column if not exists view text;
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'assessment_photos_view_check') then
    alter table public.assessment_photos
      add constraint assessment_photos_view_check
      check (view is null or view in
        ('frente','costas','lateral_direita','lateral_esquerda'));
  end if;
end $$;

-- ------------------------------------------------------------------
-- Tabelas do formulário.
-- form_submissions nasce primeiro porque form_invites.submission_id
-- aponta para ela; o vínculo de volta (invite_id) é FK normal.
-- ------------------------------------------------------------------
create table if not exists public.form_submissions (
  id uuid primary key default extensions.gen_random_uuid(),
  -- Convite que originou o envio (preenchido abaixo, após criar
  -- form_invites; on delete set null preserva a submissão se o
  -- convite for apagado à mão).
  invite_id uuid,
  -- Payload v1 completo do contrato (cadastro, rotina, anamnese,
  -- parq[7], parq_date, consents, photos em base64). Sim/não =
  -- true/false/null; null = não registrado — confirmar, nunca
  -- presumir "não".
  payload jsonb not null,
  status text not null default 'pending'
    check (status in ('pending','approved','discarded')),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  approved_student_id uuid references public.students(id)
    on delete set null,
  approved_gest_id bigint,
  discard_reason text
);

create table if not exists public.form_invites (
  id uuid primary key default extensions.gen_random_uuid(),
  -- Hash bcrypt do código TEF-XXXX-XXXX (nunca o código em claro).
  code_hash text not null,
  -- Rótulo livre para o Tiago saber para quem gerou (ex.: nome da
  -- pessoa). Volta no form_validate_code para o formulário saudar.
  label text,
  modality text,
  -- Preenchido quando o convite é para atualizar a ficha de um
  -- aluno que já existe (sugestão de vínculo para o painel; quem
  -- decide o vínculo na aprovação é o Tiago).
  student_gest_id bigint references public.student_files(gest_id)
    on delete set null,
  expires_at timestamptz not null
    default (now() + interval '30 days'),
  used_at timestamptz,
  submission_id uuid references public.form_submissions(id)
    on delete set null,
  created_at timestamptz not null default now()
);

-- Completa colunas se as tabelas já existiam numa variante antiga
-- (create table if not exists acima não adiciona coluna nova).
alter table public.form_submissions
  add column if not exists invite_id uuid,
  add column if not exists payload jsonb,
  add column if not exists status text default 'pending',
  add column if not exists submitted_at timestamptz default now(),
  add column if not exists reviewed_at timestamptz,
  add column if not exists approved_student_id uuid,
  add column if not exists approved_gest_id bigint,
  add column if not exists discard_reason text;
alter table public.form_invites
  add column if not exists code_hash text,
  add column if not exists label text,
  add column if not exists modality text,
  add column if not exists student_gest_id bigint,
  add column if not exists expires_at timestamptz
    default (now() + interval '30 days'),
  add column if not exists used_at timestamptz,
  add column if not exists submission_id uuid,
  add column if not exists created_at timestamptz default now();
update public.form_submissions set status = 'pending' where status is null;
update public.form_submissions set submitted_at = now() where submitted_at is null;

-- FK de volta submissão -> convite (só agora as duas tabelas
-- existem). Idempotente via checagem em pg_constraint.
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conname = 'form_submissions_invite_id_fkey') then
    alter table public.form_submissions
      add constraint form_submissions_invite_id_fkey
      foreign key (invite_id) references public.form_invites(id)
      on delete set null;
  end if;
end $$;

create index if not exists idx_form_invites_abertos
  on public.form_invites(expires_at) where used_at is null;
create index if not exists idx_form_submissions_status
  on public.form_submissions(status, submitted_at desc);
create index if not exists idx_form_submissions_invite
  on public.form_submissions(invite_id);

comment on table public.form_invites is
  'Convites de uso único do formulário cadastro+anamnese (código TEF-XXXX-XXXX, só hash bcrypt). Admin-only; formulário público só via RPC form_*.';
comment on table public.form_submissions is
  'Respostas do formulário cadastro+anamnese (payload v1, fotos em base64). Admin-only; pendente/descartada apaga após 90 dias.';

-- Sequências de gest_id para o que nasce no formulário, longe dos
-- ids do GEST_TE. "create sequence if not exists" não reseta uma
-- sequência já em uso ao reexecutar a migração.
create sequence if not exists public.form_student_gest_id_seq
  as bigint start with 100000;
create sequence if not exists public.form_assessment_gest_id_seq
  as bigint start with 200000;
revoke all on sequence public.form_student_gest_id_seq
  from public, anon, authenticated;
revoke all on sequence public.form_assessment_gest_id_seq
  from public, anon, authenticated;

-- RLS + grants: admin-only, mesmo padrão das demais tabelas.
-- (te_is_admin() já existe no schema.sql.)
do $$
declare t text;
begin
  foreach t in array array['form_invites','form_submissions']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
    execute format('drop policy if exists te_admin_all on public.%I', t);
    execute format(
      'create policy te_admin_all on public.%I for all to authenticated using ((select public.te_is_admin())) with check ((select public.te_is_admin()))',
      t
    );
  end loop;
end $$;

-- ------------------------------------------------------------------
-- Ajudantes internos (sem grant para ninguém: só as RPCs
-- security definer abaixo, executando como dono, os chamam).
-- ------------------------------------------------------------------

-- Normaliza o código digitado: aceita com/sem hífen, caixa
-- qualquer e espaços. Devolve 'TEF-XXXX-XXXX' ou null se o
-- formato não bater (alfabeto sem I, L, O, 0, 1 — sem ambiguidade
-- visual ao ditar/digitar).
create or replace function public.te_form_normalize_code(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when v ~ '^TEF[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$'
      then 'TEF-' || substr(v, 4, 4) || '-' || substr(v, 8, 4)
  end
  from (select regexp_replace(upper(btrim(coalesce(p_code, ''))),
                              '[^A-Z0-9]', '', 'g') as v) s;
$$;
revoke all on function public.te_form_normalize_code(text)
  from public, anon, authenticated;

-- Gera um código novo no mesmo alfabeto sem ambiguidade.
-- Rejeição de bytes >= 248 (31*8) para não enviesar o sorteio.
create or replace function public.te_form_random_code()
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_chars text := '';
  v_byte integer;
begin
  while char_length(v_chars) < 8 loop
    v_byte := get_byte(extensions.gen_random_bytes(1), 0);
    if v_byte < 248 then
      v_chars := v_chars || substr(v_alphabet, (v_byte % 31) + 1, 1);
    end if;
  end loop;
  return 'TEF-' || substr(v_chars, 1, 4) || '-' || substr(v_chars, 5, 4);
end;
$$;
revoke all on function public.te_form_random_code()
  from public, anon, authenticated;

-- Convite aberto (não usado, não expirado) dono do código, ou
-- null. Comparação por bcrypt linha a linha: são poucos convites
-- abertos por vez, custo aceitável; código errado/expirado/usado
-- devolvem o mesmo null (não vaza o motivo).
create or replace function public.te_form_invite_id_for_code(p_code text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_code text := public.te_form_normalize_code(p_code);
  v_id uuid;
begin
  if v_code is null then
    return null;
  end if;
  select i.id into v_id
  from public.form_invites i
  where i.used_at is null
    and i.expires_at > now()
    and i.code_hash = extensions.crypt(v_code, i.code_hash)
  limit 1;
  return v_id;
end;
$$;
revoke all on function public.te_form_invite_id_for_code(text)
  from public, anon, authenticated;

-- ------------------------------------------------------------------
-- RPC pública: validar código antes de abrir o formulário.
-- Devolve só {valid, modality, label}; inválido não diz o motivo.
-- ------------------------------------------------------------------
create or replace function public.form_validate_code(p_code text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_invite public.form_invites%rowtype;
begin
  select i.* into v_invite
  from public.form_invites i
  where i.id = public.te_form_invite_id_for_code(p_code);

  if not found then
    return jsonb_build_object('valid', false,
                              'modality', null, 'label', null);
  end if;
  return jsonb_build_object('valid', true,
                            'modality', v_invite.modality,
                            'label', v_invite.label);
end;
$$;

-- ------------------------------------------------------------------
-- RPC pública: enviar o formulário preenchido (uso único).
-- Valida código aberto, consents obrigatórios (lgpd + truth),
-- nome e whatsapp presentes, PAR-Q com 7 respostas e payload até
-- ~4 MB (4 fotos comprimidas em base64 cabem com folga). Insere
-- pendente e consome o convite na mesma transação: o update com
-- "used_at is null" é a trava atômica — em envio simultâneo com o
-- mesmo código, um ganha e o outro recebe codigo_invalido e a
-- inserção dele é desfeita pelo rollback.
-- ------------------------------------------------------------------
create or replace function public.form_submit(p_code text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite_id uuid := public.te_form_invite_id_for_code(p_code);
  v_submission_id uuid;
begin
  if v_invite_id is null then
    raise exception 'codigo_invalido' using errcode = '28000';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'dados_invalidos' using errcode = '22023';
  end if;
  if octet_length(p_payload::text) > 4 * 1024 * 1024 then
    raise exception 'payload_muito_grande' using errcode = '22023';
  end if;
  if coalesce(p_payload ->> 'version', '') <> '1' then
    raise exception 'versao_invalida' using errcode = '22023';
  end if;
  if coalesce(p_payload #>> '{consents,lgpd}', '') <> 'true'
     or coalesce(p_payload #>> '{consents,truth}', '') <> 'true' then
    raise exception 'consentimento_obrigatorio' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_payload #>> '{cadastro,name}', '')))
       not between 1 and 160
     or char_length(btrim(coalesce(p_payload #>> '{cadastro,whatsapp}', '')))
       < 1 then
    raise exception 'dados_invalidos' using errcode = '22023';
  end if;
  -- CASE (não OR): jsonb_array_length/elements sobre não-array
  -- levantam erro, e o Postgres não garante ordem de avaliação.
  if (case
       when jsonb_typeof(p_payload -> 'parq') is distinct from 'array'
         then true
       else jsonb_array_length(p_payload -> 'parq') <> 7
         or exists (select 1
                    from jsonb_array_elements(p_payload -> 'parq') e
                    where jsonb_typeof(e) not in ('boolean', 'null'))
     end) then
    raise exception 'parq_invalido' using errcode = '22023';
  end if;

  insert into public.form_submissions (invite_id, payload, status)
  values (v_invite_id, p_payload, 'pending')
  returning id into v_submission_id;

  update public.form_invites
  set used_at = now(), submission_id = v_submission_id
  where id = v_invite_id
    and used_at is null
    and expires_at > now();
  if not found then
    raise exception 'codigo_invalido' using errcode = '28000';
  end if;

  return jsonb_build_object('id', v_submission_id);
end;
$$;

-- ------------------------------------------------------------------
-- RPC admin: gerar convite. O código em claro volta uma única vez
-- nesta resposta; no banco fica só o hash bcrypt.
-- p_days padrão 30 (1–365). p_student_gest_id opcional: convite
-- para atualizar ficha existente (precisa existir em student_files).
-- ------------------------------------------------------------------
create or replace function public.admin_create_form_invite(
  p_label text default null,
  p_modality text default null,
  p_student_gest_id bigint default null,
  p_days integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text := public.te_form_random_code();
  v_days integer := coalesce(p_days, 30);
  v_invite public.form_invites%rowtype;
begin
  if not public.te_is_admin() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;
  if v_days < 1 or v_days > 365 then
    raise exception 'validade_invalida' using errcode = '22023';
  end if;
  if p_student_gest_id is not null and not exists (
    select 1 from public.student_files f
    where f.gest_id = p_student_gest_id
  ) then
    raise exception 'aluno_nao_encontrado' using errcode = 'P0002';
  end if;

  insert into public.form_invites
    (code_hash, label, modality, student_gest_id, expires_at)
  values (
    extensions.crypt(v_code, extensions.gen_salt('bf', 10)),
    nullif(btrim(coalesce(p_label, '')), ''),
    nullif(btrim(coalesce(p_modality, '')), ''),
    p_student_gest_id,
    now() + make_interval(days => v_days)
  )
  returning * into v_invite;

  return jsonb_build_object(
    'id', v_invite.id,
    'code', v_code,
    'label', v_invite.label,
    'modality', v_invite.modality,
    'student_gest_id', v_invite.student_gest_id,
    'expires_at', v_invite.expires_at
  );
end;
$$;

-- ------------------------------------------------------------------
-- RPC admin: aprovar submissão pendente.
--   p_mode 'novo': cria students (hash temporário trocado na hora
--     por admin_set_student_access_code, que gera o código Treino
--     TE devolvido uma vez) + student_files com gest_id da
--     sequência 100000+, active=true, monthly_fee/due_day NULL
--     (financeiro o Tiago preenche depois, nunca vem do formulário)
--     e profile.origin='formulario' forçado.
--   p_mode 'vincular': p_gest_id precisa existir em student_files;
--     aplica só as chaves presentes em p_cadastro, e só da
--     whitelist (name, modality, birth_date, whatsapp, email,
--     objective, weekly_frequency, active) — monthly_fee/due_day
--     são ignorados mesmo se vierem. profile/anamnesis são
--     substituídos pelo jsonb montado no painel (o merge de→para
--     é decidido lá); null = manter o que já está na ficha.
--   p_photo_paths {frente:path, costas:path, direita:path,
--     esquerda:path} com caminhos já subidos pelo painel ao bucket
--     privado avaliacao-fotos: cria assessment postural
--     (source='formulario', shared=false) + assessment_photos
--     (shared_with_student=false, view mapeada para
--     lateral_direita/lateral_esquerda). Vazio/null = sem fotos.
--     No 'vincular', foto exige ficha já ligada a um students
--     (assessments.student_id é obrigatório): sem vínculo com o
--     portal, aprovar sem fotos ou criar o acesso antes.
-- Retorna {student_id, gest_id, access_code, assessment_gest_id};
-- access_code só no 'novo' (null no 'vincular').
-- ------------------------------------------------------------------
create or replace function public.admin_approve_form_submission(
  p_submission_id uuid,
  p_mode text,
  p_gest_id bigint default null,
  p_cadastro jsonb default null,
  p_profile jsonb default null,
  p_anamnesis jsonb default null,
  p_photo_paths jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.form_submissions%rowtype;
  v_cadastro jsonb := coalesce(p_cadastro, '{}'::jsonb);
  v_photos jsonb := coalesce(p_photo_paths, '{}'::jsonb);
  v_name text;
  v_birth_date date;
  v_weekly integer;
  v_gest_id bigint;
  v_student_id uuid;
  v_access_code text;
  v_assessment_id uuid;
  v_assessment_gest_id bigint;
  v_photo_gest_id bigint;
  v_assessed_on date;
  v_key text;
  v_path text;
  v_view text;
begin
  if not public.te_is_admin() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;
  if p_mode not in ('novo', 'vincular') then
    raise exception 'modo_invalido' using errcode = '22023';
  end if;
  if jsonb_typeof(v_cadastro) <> 'object'
     or jsonb_typeof(v_photos) <> 'object'
     or (p_profile is not null and jsonb_typeof(p_profile) <> 'object')
     or (p_anamnesis is not null and jsonb_typeof(p_anamnesis) <> 'object') then
    raise exception 'dados_invalidos' using errcode = '22023';
  end if;

  select s.* into v_sub
  from public.form_submissions s
  where s.id = p_submission_id
  for update;
  if not found then
    raise exception 'submissao_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_sub.status <> 'pending' then
    raise exception 'submissao_nao_pendente' using errcode = '22023';
  end if;

  -- Campos do cadastro aprovados no painel (p_cadastro manda; no
  -- 'novo', nome ausente cai para o nome que veio no formulário).
  v_name := nullif(btrim(coalesce(v_cadastro ->> 'name', '')), '');
  if v_name is null and p_mode = 'novo' then
    v_name := nullif(btrim(coalesce(
      v_sub.payload #>> '{cadastro,name}', '')), '');
  end if;
  if (p_mode = 'novo' and v_name is null)
     or char_length(coalesce(v_name, '')) > 120
     or (v_cadastro ? 'name' and v_name is null) then
    raise exception 'nome_invalido' using errcode = '22023';
  end if;
  begin
    v_birth_date := nullif(btrim(coalesce(
      v_cadastro ->> 'birth_date', '')), '')::date;
    v_weekly := nullif(btrim(coalesce(
      v_cadastro ->> 'weekly_frequency', '')), '')::integer;
  exception when others then
    raise exception 'dados_invalidos' using errcode = '22023';
  end;
  if v_weekly is not null and v_weekly not between 1 and 7 then
    raise exception 'dados_invalidos' using errcode = '22023';
  end if;
  if v_cadastro ? 'active'
     and coalesce(v_cadastro ->> 'active', '') not in ('true', 'false') then
    raise exception 'dados_invalidos' using errcode = '22023';
  end if;

  if p_mode = 'novo' then
    -- gest_id novo, pulando qualquer id já usado (defensivo: a
    -- sequência começa em 100000, longe do GEST, mas reexecução/
    -- carga manual não podem colidir).
    loop
      v_gest_id := nextval('public.form_student_gest_id_seq');
      exit when not exists (select 1 from public.student_files f
                             where f.gest_id = v_gest_id)
            and not exists (select 1 from public.students s
                             where s.gest_id = v_gest_id);
    end loop;

    insert into public.students
      (name, access_code_hash, active, gest_id, modality)
    values (
      v_name,
      extensions.crypt('temporario-' || extensions.gen_random_uuid()::text,
                       extensions.gen_salt('bf', 10)),
      true,
      v_gest_id,
      nullif(btrim(coalesce(v_cadastro ->> 'modality', '')), '')
    )
    returning id into v_student_id;

    v_access_code := public.admin_set_student_access_code(v_student_id, null);

    insert into public.student_files (
      gest_id, student_id, active, name, modality, birth_date,
      whatsapp, email, objective, weekly_frequency,
      monthly_fee, due_day, profile, anamnesis, gest_synced_at
    ) values (
      v_gest_id,
      v_student_id,
      true,
      v_name,
      nullif(btrim(coalesce(v_cadastro ->> 'modality', '')), ''),
      v_birth_date,
      nullif(btrim(coalesce(v_cadastro ->> 'whatsapp', '')), ''),
      nullif(btrim(coalesce(v_cadastro ->> 'email', '')), ''),
      nullif(btrim(coalesce(v_cadastro ->> 'objective', '')), ''),
      v_weekly,
      null,  -- monthly_fee: financeiro nunca vem do formulário
      null,  -- due_day: idem
      coalesce(p_profile, '{}'::jsonb)
        || jsonb_build_object('origin', 'formulario',
                              'form_submission_id', v_sub.id),
      coalesce(p_anamnesis, '{}'::jsonb),
      null
    );
  else
    -- 'vincular': ficha precisa existir; patch só com as chaves
    -- presentes em p_cadastro e só da whitelist abaixo.
    if p_gest_id is null then
      raise exception 'aluno_nao_encontrado' using errcode = 'P0002';
    end if;
    select f.student_id into v_student_id
    from public.student_files f
    where f.gest_id = p_gest_id
    for update;
    if not found then
      raise exception 'aluno_nao_encontrado' using errcode = 'P0002';
    end if;
    v_gest_id := p_gest_id;

    update public.student_files f set
      name = case when v_cadastro ? 'name' then v_name else f.name end,
      modality = case when v_cadastro ? 'modality'
        then nullif(btrim(coalesce(v_cadastro ->> 'modality', '')), '')
        else f.modality end,
      birth_date = case when v_cadastro ? 'birth_date'
        then v_birth_date else f.birth_date end,
      whatsapp = case when v_cadastro ? 'whatsapp'
        then nullif(btrim(coalesce(v_cadastro ->> 'whatsapp', '')), '')
        else f.whatsapp end,
      email = case when v_cadastro ? 'email'
        then nullif(btrim(coalesce(v_cadastro ->> 'email', '')), '')
        else f.email end,
      objective = case when v_cadastro ? 'objective'
        then nullif(btrim(coalesce(v_cadastro ->> 'objective', '')), '')
        else f.objective end,
      weekly_frequency = case when v_cadastro ? 'weekly_frequency'
        then v_weekly else f.weekly_frequency end,
      active = case when v_cadastro ? 'active'
        then (v_cadastro ->> 'active')::boolean else f.active end,
      -- profile/anamnesis: substituição pelo jsonb do painel
      -- (merge decidido lá); null mantém o atual. monthly_fee e
      -- due_day NÃO entram aqui de propósito.
      profile = coalesce(p_profile, f.profile),
      anamnesis = coalesce(p_anamnesis, f.anamnesis)
    where f.gest_id = v_gest_id;

    -- Espelho no portal (nome/modalidade/ativo), se já houver
    -- students ligado à ficha.
    if v_student_id is not null then
      update public.students s set
        name = case when v_cadastro ? 'name' then v_name else s.name end,
        modality = case when v_cadastro ? 'modality'
          then nullif(btrim(coalesce(v_cadastro ->> 'modality', '')), '')
          else s.modality end,
        active = case when v_cadastro ? 'active'
          then (v_cadastro ->> 'active')::boolean else s.active end
      where s.id = v_student_id;
    end if;
  end if;

  -- Fotos posturais aprovadas (caminhos já no bucket privado).
  if exists (select 1 from jsonb_each_text(v_photos) e
              where e.key in ('frente','costas','direita','esquerda')
                and nullif(btrim(coalesce(e.value, '')), '') is not null) then
    if v_student_id is null then
      raise exception 'aluno_sem_acesso_portal' using errcode = '22023';
    end if;

    loop
      v_assessment_gest_id := nextval('public.form_assessment_gest_id_seq');
      exit when not exists (select 1 from public.assessments a
                             where a.gest_id = v_assessment_gest_id)
            and not exists (select 1 from public.assessment_photos p
                             where p.gest_id = v_assessment_gest_id);
    end loop;

    begin
      v_assessed_on := coalesce(
        nullif(btrim(coalesce(v_sub.payload ->> 'parq_date', '')), '')::date,
        v_sub.submitted_at::date);
    exception when others then
      v_assessed_on := v_sub.submitted_at::date;
    end;

    insert into public.assessments (
      gest_id, student_id, student_gest_id, type, assessed_on,
      data, source, shared
    ) values (
      v_assessment_gest_id,
      v_student_id,
      v_gest_id,
      'postural',
      v_assessed_on,
      jsonb_build_object(
        'origin', 'formulario',
        'form_submission_id', v_sub.id,
        'consents', coalesce(v_sub.payload -> 'consents', '{}'::jsonb)),
      'formulario',
      false
    )
    returning id into v_assessment_id;

    foreach v_key in array array['frente','costas','direita','esquerda']
    loop
      v_path := nullif(btrim(coalesce(v_photos ->> v_key, '')), '');
      if v_path is not null then
        v_view := case v_key
          when 'direita' then 'lateral_direita'
          when 'esquerda' then 'lateral_esquerda'
          else v_key
        end;
        loop
          v_photo_gest_id :=
            nextval('public.form_assessment_gest_id_seq');
          exit when not exists (select 1 from public.assessments a
                                 where a.gest_id = v_photo_gest_id)
                and not exists (select 1 from public.assessment_photos p
                                 where p.gest_id = v_photo_gest_id);
        end loop;
        insert into public.assessment_photos (
          gest_id, assessment_id, assessment_gest_id, student_id,
          student_gest_id, storage_path, kind, view,
          shared_with_student
        ) values (
          v_photo_gest_id,
          v_assessment_id,
          v_assessment_gest_id,
          v_student_id,
          v_gest_id,
          v_path,
          'postural',
          v_view,
          false
        );
      end if;
    end loop;
  end if;

  update public.form_submissions
  set status = 'approved',
      reviewed_at = now(),
      approved_student_id = v_student_id,
      approved_gest_id = v_gest_id
  where id = v_sub.id;

  return jsonb_build_object(
    'student_id', v_student_id,
    'gest_id', v_gest_id,
    'access_code', v_access_code,
    'assessment_gest_id', v_assessment_gest_id
  );
end;
$$;

-- ------------------------------------------------------------------
-- RPC admin: descartar submissão pendente (motivo opcional).
-- Descartada entra na limpeza dos 90 dias como a pendente.
-- ------------------------------------------------------------------
create or replace function public.admin_discard_form_submission(
  p_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if not public.te_is_admin() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;

  select s.status into v_status
  from public.form_submissions s
  where s.id = p_id
  for update;
  if not found then
    raise exception 'submissao_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_status <> 'pending' then
    raise exception 'submissao_nao_pendente' using errcode = '22023';
  end if;

  update public.form_submissions
  set status = 'discarded',
      reviewed_at = now(),
      discard_reason = nullif(btrim(coalesce(p_reason, '')), '')
  where id = p_id;

  return jsonb_build_object('id', p_id, 'status', 'discarded');
end;
$$;

-- ------------------------------------------------------------------
-- RPC admin/cron: apagar pendentes e descartadas com mais de 90
-- dias (decisão: não aprovado não fica guardado). Aprovadas nunca
-- são apagadas aqui. Devolve quantas foram apagadas.
-- O pg_cron roda como postgres (sem auth.uid), por isso
-- session_user postgres/supabase_admin também passa (SQL Editor e
-- cron). session_user, não current_user: dentro de security
-- definer current_user é o dono da função e liberaria qualquer
-- authenticated; via API o session_user é 'authenticator' e quem
-- decide é o te_is_admin().
-- ------------------------------------------------------------------
create or replace function public.admin_cleanup_expired_form_submissions()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if not public.te_is_admin()
     and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;

  delete from public.form_submissions
  where status in ('pending', 'discarded')
    and submitted_at < now() - interval '90 days';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

-- Permissões de execução das RPCs.
revoke all on function public.form_validate_code(text) from public;
revoke all on function public.form_submit(text, jsonb) from public;
revoke all on function public.admin_create_form_invite(text, text, bigint, integer)
  from public, anon;
revoke all on function public.admin_approve_form_submission(uuid, text, bigint, jsonb, jsonb, jsonb, jsonb)
  from public, anon;
revoke all on function public.admin_discard_form_submission(uuid, text)
  from public, anon;
revoke all on function public.admin_cleanup_expired_form_submissions()
  from public, anon;

grant execute on function public.form_validate_code(text)
  to anon, authenticated;
grant execute on function public.form_submit(text, jsonb)
  to anon, authenticated;
grant execute on function public.admin_create_form_invite(text, text, bigint, integer)
  to authenticated;
grant execute on function public.admin_approve_form_submission(uuid, text, bigint, jsonb, jsonb, jsonb, jsonb)
  to authenticated;
grant execute on function public.admin_discard_form_submission(uuid, text)
  to authenticated;
grant execute on function public.admin_cleanup_expired_form_submissions()
  to authenticated;

-- ------------------------------------------------------------------
-- Limpeza diária automática via pg_cron, se a extensão estiver
-- disponível no projeto. Se não estiver (ou sem permissão para
-- criar), a migração NÃO falha: avisa por notice e a limpeza pode
-- ser chamada pelo painel (botão/RPC) ou agendada depois. Horário
-- 03:17 UTC (madrugada no Brasil), fora do pico.
-- ------------------------------------------------------------------
do $$
begin
  execute 'create extension if not exists pg_cron';
  if exists (select 1 from cron.job
              where jobname = 'te-form-cleanup-diario') then
    perform cron.unschedule('te-form-cleanup-diario');
  end if;
  perform cron.schedule(
    'te-form-cleanup-diario',
    '17 3 * * *',
    'select public.admin_cleanup_expired_form_submissions()'
  );
  raise notice 'pg_cron: limpeza diaria do formulario agendada (te-form-cleanup-diario, 03:17 UTC).';
exception when others then
  raise notice 'pg_cron indisponivel (%): agendar a limpeza de 90 dias pelo painel ou habilitar a extensao pg_cron e reexecutar esta migracao.', sqlerrm;
end $$;

comment on function public.admin_cleanup_expired_form_submissions() is
  'Apaga submissoes do formulario pendentes/descartadas com mais de 90 dias. Agendada via pg_cron (te-form-cleanup-diario) quando a extensao existe; senao chamar pelo painel.';

-- ===== Migração 23: envio sem código =====
do $$
begin
  create unique index if not exists idx_form_submissions_email_pendente
    on public.form_submissions
       (lower(btrim(payload #>> '{cadastro,email}')))
    where status = 'pending'
      and coalesce(btrim(payload #>> '{cadastro,email}'), '') <> '';
exception when others then
  raise notice 'indice de e-mail pendente nao criado (%): resolver duplicados pendentes e reexecutar.', sqlerrm;
end $$;

create or replace function public.form_submit_public(
  p_payload jsonb,
  p_honeypot text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_whatsapp text;
  v_submission_id uuid;
  v_key text;
  v_photo text;
begin
  -- Honeypot: humano nunca preenche o campo escondido. Robô recebe
  -- um "sucesso" vazio e nada é gravado.
  if coalesce(btrim(p_honeypot), '') <> '' then
    return jsonb_build_object('id', null, 'ok', true);
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'dados_invalidos' using errcode = '22023';
  end if;
  if octet_length(p_payload::text) > 4 * 1024 * 1024 then
    raise exception 'payload_muito_grande' using errcode = '22023';
  end if;
  if coalesce(p_payload ->> 'version', '') <> '1' then
    raise exception 'versao_invalida' using errcode = '22023';
  end if;
  if coalesce(p_payload #>> '{consents,lgpd}', '') <> 'true'
     or coalesce(p_payload #>> '{consents,truth}', '') <> 'true' then
    raise exception 'consentimento_obrigatorio' using errcode = '22023';
  end if;

  v_email := lower(btrim(coalesce(p_payload #>> '{cadastro,email}', '')));
  v_whatsapp := regexp_replace(
    coalesce(p_payload #>> '{cadastro,whatsapp}', ''), '\D', '', 'g');
  if char_length(btrim(coalesce(p_payload #>> '{cadastro,name}', '')))
       not between 1 and 160
     or char_length(v_whatsapp) not between 10 and 13
     or char_length(v_email) not between 5 and 254
     or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'dados_invalidos' using errcode = '22023';
  end if;

  if (case
       when jsonb_typeof(p_payload -> 'parq') is distinct from 'array'
         then true
       else jsonb_array_length(p_payload -> 'parq') <> 7
         or exists (select 1
                    from jsonb_array_elements(p_payload -> 'parq') e
                    where jsonb_typeof(e) not in ('boolean', 'null'))
     end) then
    raise exception 'parq_invalido' using errcode = '22023';
  end if;

  -- Fotos: só JPEG base64 do formulário, tamanho limitado por foto.
  if jsonb_typeof(p_payload -> 'photos') = 'object' then
    foreach v_key in array array['frente','costas','direita','esquerda']
    loop
      v_photo := p_payload #>> array['photos', v_key];
      if v_photo is not null
         and (v_photo !~ '^data:image/jpeg;base64,[A-Za-z0-9+/=]+$'
              or char_length(v_photo) > 1200000) then
        raise exception 'foto_invalida' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- Teto global anti-flood.
  if (select count(*) from public.form_submissions
       where submitted_at > now() - interval '1 hour') >= 30 then
    raise exception 'limite_envios' using errcode = '22023';
  end if;

  -- 1 pendente por e-mail, sem corrida: serializa por e-mail na
  -- transação e confere; o índice único parcial é a segunda trava.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('te-form-email:' || v_email));
  if exists (select 1 from public.form_submissions
              where status = 'pending'
                and lower(btrim(payload #>> '{cadastro,email}')) = v_email) then
    raise exception 'email_ja_pendente' using errcode = '23505';
  end if;

  insert into public.form_submissions (invite_id, payload, status)
  values (null, p_payload, 'pending')
  returning id into v_submission_id;

  return jsonb_build_object('id', v_submission_id, 'ok', true);
end;
$$;

revoke all on function public.form_submit_public(jsonb, text) from public;
grant execute on function public.form_submit_public(jsonb, text)
  to anon, authenticated;

comment on function public.form_submit_public(jsonb, text) is
  'Envio publico do formulario cadastro+anamnese sem codigo (link direto). Anti-spam: honeypot, limite de tamanho/fotos, 1 pendente por e-mail, teto 30/hora. Cai pendente no painel.';

-- Conferência final (uma linha). Esperado:
-- tabelas=2, rls_ligado=2, politicas_admin=2, anon_tabelas=0,
-- authenticated_crud=8, rpc_publica_anon=1, rpc_admin_anon=0,
-- rpc_admin_authenticated=4, indice_email=1.
-- formularios_pendentes = quantos aguardam revisão no painel
-- (só a contagem; nenhum dado pessoal é exibido).
select
  (select count(*) from information_schema.tables
    where table_schema='public'
      and table_name in ('form_invites','form_submissions')) as tabelas,
  (select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relrowsecurity
      and c.relname in ('form_invites','form_submissions')) as rls_ligado,
  (select count(*) from pg_policies
    where schemaname='public'
      and tablename in ('form_invites','form_submissions')
      and policyname='te_admin_all') as politicas_admin,
  (has_table_privilege('anon','public.form_invites','select')::int
   +has_table_privilege('anon','public.form_invites','insert')::int
   +has_table_privilege('anon','public.form_submissions','select')::int
   +has_table_privilege('anon','public.form_submissions','insert')::int)
    as anon_tabelas,
  (has_table_privilege('authenticated','public.form_invites','select')::int
   +has_table_privilege('authenticated','public.form_invites','insert')::int
   +has_table_privilege('authenticated','public.form_invites','update')::int
   +has_table_privilege('authenticated','public.form_invites','delete')::int
   +has_table_privilege('authenticated','public.form_submissions','select')::int
   +has_table_privilege('authenticated','public.form_submissions','insert')::int
   +has_table_privilege('authenticated','public.form_submissions','update')::int
   +has_table_privilege('authenticated','public.form_submissions','delete')::int)
    as authenticated_crud,
  has_function_privilege('anon','public.form_submit_public(jsonb, text)','execute')::int
    as rpc_publica_anon,
  (has_function_privilege('anon','public.admin_approve_form_submission(uuid, text, bigint, jsonb, jsonb, jsonb, jsonb)','execute')::int
   +has_function_privilege('anon','public.admin_discard_form_submission(uuid, text)','execute')::int
   +has_function_privilege('anon','public.admin_cleanup_expired_form_submissions()','execute')::int
   +has_function_privilege('anon','public.admin_create_form_invite(text, text, bigint, integer)','execute')::int)
    as rpc_admin_anon,
  (has_function_privilege('authenticated','public.admin_approve_form_submission(uuid, text, bigint, jsonb, jsonb, jsonb, jsonb)','execute')::int
   +has_function_privilege('authenticated','public.admin_discard_form_submission(uuid, text)','execute')::int
   +has_function_privilege('authenticated','public.admin_cleanup_expired_form_submissions()','execute')::int
   +has_function_privilege('authenticated','public.admin_create_form_invite(text, text, bigint, integer)','execute')::int)
    as rpc_admin_authenticated,
  (select count(*) from pg_indexes
    where schemaname='public'
      and indexname='idx_form_submissions_email_pendente') as indice_email,
  (select count(*) from public.form_submissions
    where status='pending') as formularios_pendentes;
