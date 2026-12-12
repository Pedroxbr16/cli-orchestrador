import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { PassThrough, Readable, Writable } from 'node:stream';
import { chatCommand } from '../src/commands/chat.js';

const exec = promisify(execFile);
const cli = resolve('src/cli.js');

const FAKE = `#!/bin/sh
if [ "$1" = login ]; then
  [ "$2" = status ] && exit 0
  exit 1
fi
if [ "$1" = app-server ]; then
  read -r hello
  printf '%s\\n' '{"id":0,"result":{}}'
  read -r initialized
  read -r request
  case "$request" in
    *model/list*) printf '%s\\n' '{"id":1,"result":{"data":[{"model":"modelo-teste","displayName":"Modelo de teste"}]}}';;
    *) printf '%s\\n' '{"id":1,"result":{"rateLimits":{"primary":{"usedPercent":22,"windowDurationMins":300,"resetsAt":4102444800}}}}';;
  esac
  exit 0
fi
out=""; prev="";
for a in "$@"; do
  if [ "$prev" = "-o" ]; then out="$a"; fi
  prev="$a";
done
printf '%s\\n' '{"type":"turn.started"}' '{"type":"item.completed","item":{"type":"reasoning","text":"Resumo simulado do provedor."}}'
printf 'resposta simulada\\n\\n| Item | Estado |\\n| --- | --- |\\n| Testes | OK |\\n' > "$out"
case "$prev" in *"TURNO ANTERIOR DESTE CHAT"*) printf '\\nRetomou o turno anterior.\\n' >> "$out";; esac
printf '%s\\n' '{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":70,"output_tokens":20}}'
exit 0
`;

async function repository(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'oraculo-chat-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await exec('git', ['init', '-b', 'main', cwd]);
  await exec('git', ['config', 'user.name', 'Oraculo test'], { cwd });
  await exec('git', ['config', 'user.email', 'test@example.invalid'], { cwd });
  await writeFile(join(cwd, 'sample.txt'), 'hello\n');
  await exec('git', ['add', 'sample.txt'], { cwd });
  await exec('git', ['commit', '-m', 'initial'], { cwd });
  await mkdir(join(cwd, 'agents/revisor'), { recursive: true });
  await writeFile(join(cwd, 'agents/revisor/agent.yaml'),
    'name: revisor\ndescription: revisao somente leitura\nengine: codex\nrole: reviewer\nskills: [code-review]\n' +
    'permissions:\n  filesystem: read-only\n  gitLocal: read-only\n  gitRemote: disabled\n');
  await writeFile(join(cwd, 'agents/revisor/prompt.md'), '# Revisor\nRevise sem modificar.\n');
  await mkdir(join(cwd, 'agents/bloqueado'), { recursive: true });
  await writeFile(join(cwd, 'agents/bloqueado/agent.yaml'),
    'name: bloqueado\ndescription: engine sem integração\nengine: opencode\nrole: developer\nskills: []\n');
  await writeFile(join(cwd, 'agents/bloqueado/prompt.md'), '# Bloqueado\nNada.\n');
  const bin = await mkdtemp(join(tmpdir(), 'oraculo-fakebin-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(join(bin, 'codex'), FAKE, { mode: 0o755 });
  const previous = process.env.PATH;
  process.env.PATH = bin + ':' + previous;
  t.after(() => { process.env.PATH = previous; });
  return cwd;
}

function session(lines) {
  const input = Readable.from(lines.map((line) => line + '\n'));
  let text = '';
  const output = new Writable({ write(chunk, _encoding, callback) { text += chunk.toString(); callback(); } });
  return { input, output, text: () => text };
}

test('chat responde turnos e encerra com /sair', async (t) => {
  const cwd = await repository(t);
  const { input, output, text } = session(['revise sample.txt', '/sair']);
  const result = await chatCommand({ agent: 'revisor', cwd, input, output });
  assert.equal(result.success, true);
  assert.equal(result.turns, 1);
  assert.match(text(), /resposta simulada/);
  assert.doesNotMatch(text(), /Resumo simulado do provedor/);
  assert.match(text(), /Sessão encerrada \(1 turno\(s\)\)/);
});

test('chat retoma o contexto salvo em outra sessão sem reaproveitar aprovação', async (t) => {
  const cwd = await repository(t);
  await proposeFileChange('hello', 'revisado');
  const initial = session(['altere sample.txt; token=credencial-teste', '/aplicar', '/salvar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...initial });
  const id = initial.text().match(/Conversa salva · \/resume ([\da-f-]+)/)?.[1];
  assert.ok(id);
  const file = join(cwd, '.oraculo/conversations', `${id}.json`);
  const stored = await readFile(file, 'utf8');
  assert.match(stored, /token=\[REDACTED\]/);
  assert.doesNotMatch(stored, /credencial-teste/);
  // Registros das versões anteriores não contêm a lista de turnos compactados.
  const { turn, requests } = JSON.parse(stored);
  await writeFile(file, JSON.stringify({ turn, requests }));

  const resumed = session(['/resume', '1', '/context', '/aplicar confirmar', 'detalhe a proposta', '/clear', '/context', '/sair']);
  const result = await chatCommand({ agent: 'revisor', cwd, ...resumed });
  assert.equal(result.turns, 1);
  assert.match(resumed.text(), /Retomar conversa[\s\S]*Conversa retomada/);
  assert.match(resumed.text(), /Último turno: revisor · codex · padrão[\s\S]*Proposta: nenhuma/);
  assert.match(resumed.text(), /Revise o diff com \/aplicar antes de confirmar/);
  assert.match(resumed.text(), /Retomou o turno anterior/);
  assert.match(resumed.text(), /Nova conversa[\s\S]*Último turno: nenhum/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'hello\n');
});

test('chat retoma respostas antigas compactadas e só as envia ao perfil e modelo de origem', async (t) => {
  const cwd = await repository(t);
  const codex = join(process.env.PATH.split(':')[0], 'codex');
  const capture = join(cwd, 'prompts-capturados');
  await writeFile(codex, FAKE.replace(/\nexit 0\n$/, () =>
    `\ncase "$prev" in *"TAREFA:
primeira tarefa"*) printf 'decisão anterior; token=credencial-antiga\\n' > "$out";; esac
printf '%s\\000' "$prev" >> "${capture}"\nexit 0\n`));
  const initial = session(['primeira tarefa', 'segunda tarefa', '/salvar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...initial });
  const id = initial.text().match(/Conversa salva · \/resume ([\da-f-]+)/)?.[1];
  assert.ok(id);

  const resumed = session([
    `/resume ${id}`, '/context', 'terceira tarefa', '/agent config revisor model outro', 'quarta tarefa', '/sair',
  ]);
  await chatCommand({ agent: 'revisor', cwd, ...resumed });
  assert.match(resumed.text(), /Turnos compactados: 1/);
  const [, , matching, changedModel] = (await readFile(capture, 'utf8')).split('\0');
  assert.match(matching, /"history":\[\{"task":"primeira tarefa","answer":"decisão anterior; token=\[REDACTED\]/);
  assert.doesNotMatch(matching, /credencial-antiga/);
  assert.doesNotMatch(changedModel, /"history"|TURNO ANTERIOR DESTE CHAT|decisão anterior/);
});

test('chat prepara perfis em um projeto novo e responde à primeira tarefa sem /iniciar', async (t) => {
  const cwd = await repository(t);
  await rm(join(cwd, 'agents'), { recursive: true });
  const fresh = session(['explique este projeto', '/sair']);
  const result = await chatCommand({ cwd, ...fresh });
  assert.equal(result.turns, 1);
  assert.match(fresh.text(), /→ developer/);
  assert.match(fresh.text(), /resposta simulada/);
  assert.doesNotMatch(fresh.text(), /\/iniciar/);
  await access(join(cwd, 'agents/infra/agent.yaml'));
  await access(join(cwd, 'knowledge/global/especialidades/backend.md'));
});

test('chat não instala perfis automaticamente se o projeto não permite escrita', async (t) => {
  const cwd = await repository(t);
  await rm(join(cwd, 'agents'), { recursive: true });
  await writeFile(join(cwd, 'oraculo.config.json'), '{"permissions":{"filesystem":"read-only"}}');
  const fresh = session(['/agents', '/sair']);
  await chatCommand({ cwd, ...fresh });
  assert.match(fresh.text(), /Nenhum perfil definido/);
  await assert.rejects(access(join(cwd, 'agents')), { code: 'ENOENT' });
});

async function proposeFileChange(before, after, corrected) {
  const diff = (value) => [
    '```diff',
    'diff --git a/sample.txt b/sample.txt',
    '--- a/sample.txt',
    '+++ b/sample.txt',
    '@@ -1 +1 @@',
    `-${before}`,
    `+${value}`,
    '```',
  ];
  const reply = (value) => `cat > "$out" <<'PROPOSAL'\n${diff(value).join('\n')}\nPROPOSAL`;
  const script = corrected ? `case "$prev" in
  *"SAÍDA DA ETAPA ANTERIOR"*"workflow.test"*"expected fixed"*"previousDiff"*) ${reply(corrected)}
    ;;
  *) ${reply(after)}
    ;;
esac` : reply(after);
  const codex = join(process.env.PATH.split(':')[0], 'codex');
  await writeFile(codex, FAKE.replace(
    /^printf 'resposta simulada.*$/m,
    () => script,
  ));
}

test('chat revisa antes de aplicar uma proposta manual', async (t) => {
  const cwd = await repository(t);
  await proposeFileChange('hello', 'revisado');

  const review = session(['altere sample.txt', '/aplicar confirmar', '/aplicar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...review });
  assert.match(review.text(), /Revise o diff com \/aplicar antes de confirmar/);
  assert.match(review.text(), /Arquivos: sample\.txt\nDigite \/aplicar confirmar/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'hello\n');

  const confirm = session(['altere sample.txt', '/aplicar', '/aplicar confirmar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...confirm });
  assert.match(confirm.text(), /Diff aplicado ao checkout: sample\.txt/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'revisado\n');
  assert.equal((await exec('git', ['diff', '--cached', '--name-only'], { cwd })).stdout, '');
});

async function configureMake(cwd, argv) {
  await writeFile(join(cwd, 'oraculo.config.json'), JSON.stringify({ workflow: { test: argv } }));
}

test('/fazer testa em worktree e exige revisão e confirmação no checkout', async (t) => {
  const cwd = await repository(t);
  await proposeFileChange('hello', 'feito');
  await configureMake(cwd, ['node', '-e',
    'const {readFileSync}=require("node:fs"); if (readFileSync("sample.txt","utf8")!=="feito\\n" || ' +
    'readFileSync("../../sample.txt","utf8")!=="hello\\n") process.exit(1);']);
  const make = session([
    '/fazer altere sample.txt', '/aplicar confirmar', '/aplicar', '/aplicar confirmar', '/sair',
  ]);
  await chatCommand({ agent: 'revisor', cwd, ...make });
  assert.match(make.text(), /Testes passaram na worktree/);
  assert.match(make.text(), /Revise o diff com \/aplicar antes de confirmar/);
  assert.match(make.text(), /Diff aplicado ao checkout: sample\.txt/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'feito\n');
  assert.equal((await exec('git', ['diff', '--cached', '--name-only'], { cwd })).stdout, '');
  assert.doesNotMatch((await exec('git', ['worktree', 'list'], { cwd })).stdout, /make-/);
  assert.equal((await exec('git', ['branch', '--list', 'wt/make-*'], { cwd })).stdout, '');
  const audit = (await readFile(join(cwd, '.oraculo/logs/agents.jsonl'), 'utf8')).trim().split('\n')
    .map((line) => JSON.parse(line)).filter(({ workflow }) => workflow === 'proposal');
  assert.deepEqual(audit.map(({ event }) => event), ['started', 'profile-selected', 'checking', 'passed', 'reviewed', 'applied']);
  assert.equal(new Set(audit.map(({ id }) => id)).size, 1);
  assert.equal(audit[3].patchHash, audit[5].patchHash);
  assert.doesNotMatch(JSON.stringify(audit), /altere sample|diff --git/);
});

test('/fazer com teste falho não aplica a proposta nem deixa worktree temporária', async (t) => {
  const cwd = await repository(t);
  await proposeFileChange('hello', 'feito');
  await configureMake(cwd, ['node', '-e', 'process.exit(7)']);
  const make = session(['/fazer altere sample.txt', '/aplicar confirmar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...make });
  assert.match(make.text(), /Testes falharam/);
  assert.match(make.text(), /Revise o diff com \/aplicar antes de confirmar/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'hello\n');
  assert.doesNotMatch((await exec('git', ['worktree', 'list'], { cwd })).stdout, /make-/);
});

test('/fazer passa a falha para uma única correção e só oferece o diff que passou', async (t) => {
  const cwd = await repository(t);
  await proposeFileChange('hello', 'wrong', 'fixed');
  await writeFile(join(cwd, 'oraculo.config.json'), JSON.stringify({
    workflow: { retryOnce: true, test: ['node', '-e',
      'if (require("node:fs").readFileSync("sample.txt","utf8")!=="fixed\\n") {' +
      'console.error("expected fixed"); process.exit(7); }'] },
  }));
  const make = session(['/fazer altere sample.txt', '/aplicar', '/aplicar confirmar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...make });
  assert.match(make.text(), /Testes falharam \(7\)/);
  assert.match(make.text(), /Pedindo uma única correção/);
  assert.match(make.text(), /Testes passaram na worktree/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'fixed\n');
});

test('/fazer não testa de novo quando o agente devolve o mesmo diff', async (t) => {
  const cwd = await repository(t);
  await proposeFileChange('hello', 'wrong');
  await writeFile(join(cwd, 'oraculo.config.json'), JSON.stringify({
    workflow: { retryOnce: true, test: ['node', '-e', 'process.exit(7)'] },
  }));
  const make = session(['/fazer altere sample.txt', '/aplicar confirmar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...make });
  assert.match(make.text(), /A correção não trouxe um diff novo/);
  assert.equal(make.text().match(/Testes falharam/g)?.length, 1);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'hello\n');
});

async function confirmAfterReview(cwd, task, changeCheckout) {
  const input = new PassThrough();
  let transcript = '';
  const output = new Writable({
    write(chunk, _encoding, callback) {
      const line = chunk.toString();
      transcript += line;
      if (line.startsWith('Digite /aplicar confirmar')) {
        changeCheckout().then(
          () => input.end('/aplicar confirmar\n/sair\n'), (error) => input.destroy(error),
        );
      }
      callback();
    },
  });
  input.write(`${task}\n/aplicar\n`);
  await chatCommand({ agent: 'revisor', cwd, input, output });
  return transcript;
}

test('confirmação recusa arquivo que mudou depois da revisão', async (t) => {
  const cwd = await repository(t);
  await proposeFileChange('hello', 'feito');
  const transcript = await confirmAfterReview(cwd, 'altere sample.txt', () =>
    writeFile(join(cwd, 'sample.txt'), 'hello\nmudança local\n'));
  assert.match(transcript, /os arquivos mudaram desde a revisão/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'hello\nmudança local\n');
});

test('confirmação de /fazer recusa um novo HEAD mesmo com arquivos idênticos', async (t) => {
  const cwd = await repository(t);
  await proposeFileChange('hello', 'feito');
  await configureMake(cwd, ['node', '-e', '']);
  const transcript = await confirmAfterReview(cwd, '/fazer altere sample.txt', () =>
    exec('git', ['commit', '--allow-empty', '-m', 'nova base'], { cwd }));
  assert.match(transcript, /O checkout mudou desde o teste/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'hello\n');
});

test('/retomar carrega proposta testada sem repetir testes nem restaurar aprovação', async (t) => {
  const cwd = await repository(t);
  await proposeFileChange('hello', 'feito');
  await writeFile(join(cwd, 'oraculo.config.json'), JSON.stringify({
    chat: { persistProposals: true },
    workflow: { test: ['node', '-e', 'console.log("check executado")'] },
  }));
  const initial = session(['/fazer tarefa privada', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...initial });
  const [, id] = /Proposta salva · \/retomar ([\w-]+)/.exec(initial.text());
  const file = join(cwd, '.oraculo/proposals', `${id}.json`);
  const saved = await readFile(file, 'utf8');
  assert.match(saved, /diff --git/);
  assert.doesNotMatch(saved, /tarefa privada|check executado|approval/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'hello\n');

  const resume = session(['/retomar', '/aplicar confirmar', '/aplicar', '/aplicar confirmar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...resume });
  assert.match(resume.text(), /Proposta retomada \(testada em worktree\)/);
  assert.match(resume.text(), /Revise o diff com \/aplicar antes de confirmar/);
  assert.match(resume.text(), /Diff aplicado ao checkout: sample\.txt/);
  assert.doesNotMatch(resume.text(), /check executado/);
  await assert.rejects(access(file), { code: 'ENOENT' });
  await writeFile(join(cwd, 'sample.txt'), 'hello\n');
  const repeat = session([`/retomar ${id}`, '/aplicar confirmar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...repeat });
  assert.match(repeat.text(), /Proposta indisponível/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'hello\n');
});

test('retomada e descarte de proposta manual respeitam configuração e snapshot', async (t) => {
  const cwd = await repository(t);
  await proposeFileChange('hello', 'feito');
  const disabled = session(['altere sample.txt', '/aplicar', '/retomar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...disabled });
  assert.match(disabled.text(), /habilite chat\.persistProposals/);
  await assert.rejects(access(join(cwd, '.oraculo/proposals')), { code: 'ENOENT' });

  await writeFile(join(cwd, 'oraculo.config.json'), JSON.stringify({ chat: { persistProposals: true } }));
  const review = session(['altere sample.txt', '/aplicar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...review });
  assert.match(review.text(), /Proposta salva/);
  await writeFile(join(cwd, 'sample.txt'), 'hello\nmudança local\n');
  const stale = session(['/retomar', '/aplicar', '/aplicar confirmar', '/aplicar cancelar', '/retomar', '/sair']);
  await chatCommand({ agent: 'revisor', cwd, ...stale });
  assert.match(stale.text(), /os arquivos mudaram desde a revisão/);
  assert.match(stale.text(), /Revise o diff com \/aplicar antes de confirmar/);
  assert.match(stale.text(), /Não há propostas salvas pendentes/);
  assert.equal(await readFile(join(cwd, 'sample.txt'), 'utf8'), 'hello\nmudança local\n');
});

test('chat preserva fatos verificados ao trocar de perfil e limpa o contexto com /new', async (t) => {
  const cwd = await repository(t);
  await mkdir(join(cwd, 'agents/revisora'));
  const original = await readFile(join(cwd, 'agents/revisor/agent.yaml'), 'utf8');
  await writeFile(join(cwd, 'agents/revisora/agent.yaml'), original.replace('name: revisor', 'name: revisora'));
  await writeFile(join(cwd, 'agents/revisora/prompt.md'), 'Outras instruções de revisão.\n');
  await proposeFileChange('hello', 'feito');
  await configureMake(cwd, ['node', '-e', '']);
  const codex = join(process.env.PATH.split(':')[0], 'codex');
  const capture = join(cwd, 'prompts-capturados');
  await writeFile(codex, (await readFile(codex, 'utf8')).replace(/\nexit 0\n$/, () =>
    `\nprintf '%s\\000' "$prev" >> "${capture}"\nexit 0\n`));

  const chat = session([
    '/fazer mude o texto inicial', '/aplicar', '/aplicar confirmar',
    '/agent revisora', 'qual foi o resultado?', '/new', 'qual foi o resultado?', '/sair',
  ]);
  await chatCommand({ agent: 'revisor', cwd, ...chat });
  const [first, following, reset] = (await readFile(capture, 'utf8')).split('\0');
  assert.doesNotMatch(first, /CONTEXTO DO CHAT/);
  assert.match(following, /Outras instruções de revisão/);
  assert.doesNotMatch(following, /TURNO ANTERIOR DESTE CHAT/);
  assert.match(following, /"requests":\["mude o texto inicial"\]/);
  assert.match(following, /"lastCheck":\{[^}]*"status":"passed"[^}]*"files":\["sample.txt"\]/);
  assert.match(following, /"appliedFiles":\["sample.txt"\]/);
  assert.doesNotMatch(reset, /CONTEXTO DO CHAT|TURNO ANTERIOR DESTE CHAT/);
});

test('chat ignora vazio, ajuda, troca de agente e segue após erro', async (t) => {
  const cwd = await repository(t);
  const { input, output, text } = session(['', '/help', '/agent', '/agent inexistente', '/agent bloqueado', 'oi', '/sair']);
  const result = await chatCommand({ agent: 'revisor', cwd, input, output });
  assert.equal(result.turns, 0);
  assert.match(text(), /esta ajuda/);
  assert.match(text(), /Agente atual: revisor/);
  assert.match(text(), /não encontrado ou inválido/);
  assert.match(text(), /Agente: bloqueado/);
  assert.match(text(), /AGENT_POLICY_UNSUPPORTED/);
});

test('/connect lista provedores e preserva o login interativo em saída por pipe', async (t) => {
  const cwd = await repository(t);
  const { input, output, text } = session(['/connect', '1', '/connect desconhecido', '/sair']);
  const result = await chatCommand({ cwd, input, output });
  assert.equal(result.turns, 0);
  assert.match(text(), /OpenAI · Codex — Login confirmado pelo CLI/);
  assert.match(text(), /Anthropic · Claude Code/);
  assert.match(text(), /OpenCode V2/);
  assert.match(text(), /terminal interativo: codex login/);
  assert.match(text(), /Uso: \/connect \[codex\|claude\|opencode\]/);
});

test('/models salva o modelo selecionado e /new reinicia o contexto da conversa', async (t) => {
  const cwd = await repository(t);
  const { input, output, text } = session([
    '/models', '2', '2', '/agent config revisor',
    'revise o código', 'continue a revisão', '/new', 'revise os testes', '/sair',
  ]);
  const result = await chatCommand({ cwd, input, output });
  assert.equal(result.turns, 3);
  assert.match(text(), /Modelo de teste · modelo-teste/);
  assert.match(text(), /revisor \| engine=codex \| model=modelo-teste/);
  assert.match(text(), /Nova conversa · contexto e contador reiniciados/);
  assert.equal(text().match(/Retomou o turno anterior/g)?.length, 1);
});

test('chat permite navegar pelo menu e trocar de perfil sem enviar as opções ao agente', async (t) => {
  const cwd = await repository(t);
  const { input, output, text } = session([
    '/menu', '99', '1', '3', '/agent', '/rota revisar possíveis regressões',
    '/escolher', '1', '/agent',
    '/menu', '0', '/agent', '/sair',
  ]);
  const result = await chatCommand({ cwd, input, output });
  assert.equal(result.turns, 0);
  assert.match(text(), /Menu de atalhos/);
  assert.match(text(), /Escolha um número de 0 a 10/);
  assert.match(text(), /1\. Roteamento automático \(ativo\)/);
  assert.match(text(), /3\. revisor/);
  assert.match(text(), /Agente atual: revisor/);
  assert.match(text(), /→ revisor \(reviewer\): intenção/);
  assert.match(text(), /Agente atual: auto/);
});

test('chat --auto roteia cada mensagem sem executar escrita', async (t) => {
  const cwd = await repository(t);
  const { input, output, text } = session(['revisar possíveis regressões', '/sair']);
  const result = await chatCommand({ auto: true, cwd, input, output });
  assert.equal(result.turns, 1);
  assert.match(text(), /→ revisor/);
  assert.equal(text().includes('codex'), false);
  assert.match(text(), /resposta simulada/);
});

test('chat sem agente usa roteamento automático e nunca expõe o engine', async (t) => {
  const cwd = await repository(t);
  const { input, output, text } = session(['revisar possíveis regressões', '/sair']);
  const result = await chatCommand({ cwd, input, output });
  assert.equal(result.turns, 1);
  assert.match(text(), /Agente: auto/);
  assert.match(text(), /→ revisor:/);
  assert.equal(text().includes('codex'), false);
  assert.equal(text().includes('opencode'), false);
});
test('chat rejeita combinação e agente inválidos antes do loop', async (t) => {
  const cwd = await repository(t);
  const { input, output } = session(['/sair']);
  await assert.rejects(chatCommand({ agent: 'revisor', auto: true, cwd, input, output }), /sem agente explícito/);
  await assert.rejects(chatCommand({ agent: 'inexistente', cwd, input, output }), /não encontrado ou inválido/);
  await assert.rejects(chatCommand({ agent: 'codex', cwd, input, output }), /perfil definido em agents/);
});

test('CLI expõe o comando chat', async (t) => {
  const cwd = await repository(t);
  const run = (args) => exec(process.execPath, [cli, ...args], { cwd });
  assert.match((await run(['chat', '--help'])).stdout, /interativa/);
});

test('CLI sem subcomando abre o chat diretamente', async (t) => {
  const cwd = await repository(t);
  const result = await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [cli], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', rejectPromise);
    child.on('close', (code) => code === 0
      ? resolvePromise({ stdout, stderr })
      : rejectPromise(new Error(stderr || 'exit ' + code)));
    child.stdin.end('/sair\n');
  });
  assert.match(result.stdout, /Oraculo chat/);
  assert.match(result.stdout, /Agente: auto/);
});
test('histórico persiste capado em 200 linhas entre sessões', async (t) => {
  const cwd = await repository(t);
  await mkdir(join(cwd, '.oraculo'), { recursive: true });
  const filling = Array.from({ length: 250 }, (_, index) => `antiga-${index}`);
  await writeFile(join(cwd, '.oraculo/chat-history'), filling.join('\n') + '\n');
  const { input, output, text } = session(['nova pergunta', '/sair']);
  const result = await chatCommand({ agent: 'revisor', cwd, input, output });
  assert.equal(result.turns, 1);
  const saved = (await readFile(join(cwd, '.oraculo/chat-history'), 'utf8')).split('\n').filter(Boolean);
  assert.ok(saved.length <= 200);
  assert.ok(saved.includes('nova pergunta'));
  assert.match(text(), /resposta simulada/);
});

test('projeto read-only avisa e segue sem persistir histórico', async (t) => {
  const cwd = await repository(t);
  await writeFile(join(cwd, 'oraculo.config.json'), '{"permissions":{"filesystem":"read-only"}}');
  const { input, output, text } = session(['oi', '/sair']);
  const result = await chatCommand({ agent: 'bloqueado', cwd, input, output });
  assert.equal(result.turns, 0);
  assert.match(text(), /AGENT_POLICY_UNSUPPORTED/);
  assert.match(text(), /histórico não persistido/);
  await assert.rejects(access(join(cwd, '.oraculo/chat-history')));
});

test('com TTY o spinner não quebra o turno', async (t) => {
  const cwd = await repository(t);
  const input = Readable.from(['revise sample.txt\n', '/sair\n']);
  let text = '';
  const output = new Writable({ write(chunk, _encoding, callback) { text += chunk.toString(); callback(); } });
  output.isTTY = true;
  // Stubs de cursor para o spinner (ora) sem terminal real.
  output.cursorTo = () => true;
  output.clearLine = () => true;
  output.moveCursor = () => true;
  const result = await chatCommand({ agent: 'revisor', cwd, input, output });
  assert.equal(result.turns, 1);
  assert.match(text, /resposta simulada/);
});

test('com TTY o visual usa marca, prompt limpo e resposta identificada pelo agente', async (t) => {
  const cwd = await repository(t);
  const input = Readable.from(['revise sample.txt\n', '/sair\n']);
  let text = '';
  const output = new Writable({ write(chunk, _encoding, callback) { text += chunk.toString(); callback(); } });
  output.isTTY = true;
  output.columns = 80;
  output.cursorTo = () => true;
  output.clearLine = () => true;
  output.moveCursor = () => true;
  const result = await chatCommand({ agent: 'revisor', cwd, input, output });
  assert.equal(result.turns, 1);
  assert.match(text, /◈ Oraculo\s+\/\s+Chat de desenvolvimento/);
  assert.match(text, /Projeto .*Perfil revisor\s+·\s+Só leitura/);
  assert.match(text, /❯ revisor ·/);
  assert.match(text, /● revisor[\s\S]*│ resposta simulada/);
  assert.match(text, /┌─+┬─+┐/);
  assert.match(text, /│ Testes\s+│ OK\s+│/);
  assert.equal(text.includes('interactive chat'), false);
  assert.equal(text.includes('/agents · /agent'), false);
  assert.equal(text.includes('oraculo/revisor>'), false);
  assert.equal(text.includes('codex'), false);
});

test('TTY troca o banner pela conversa e mostra tokens reais e cota no painel', async (t) => {
  const cwd = await repository(t);
  const previousTerm = process.env.TERM;
  process.env.TERM = 'xterm';
  t.after(() => {
    if (previousTerm === undefined) delete process.env.TERM;
    else process.env.TERM = previousTerm;
  });
  const commands = [
    '/help', '/agent config revisor model modelo-teste', '/agent config revisor effort high',
    'revise sample.txt', '/thinking', 'detalhe a resposta', '/uso', '/agent revisor', '/sair',
  ];
  const input = new PassThrough();
  let transcript = '';
  const output = new Writable({
    write(chunk, _encoding, callback) {
      const text = chunk.toString();
      transcript += text;
      if (/❯ (auto|revisor) · $/.test(text) && commands.length) {
        const command = commands.shift();
        queueMicrotask(() => input.write(command + '\r'));
      }
      callback();
    },
  });
  input.isTTY = true;
  output.isTTY = true;
  output.columns = 120;
  let clears = 0;
  output.clearScreenDown = () => { clears++; return true; };
  output.cursorTo = () => true;
  output.clearLine = () => true;
  output.moveCursor = () => true;
  const result = await chatCommand({ cwd, input, output });
  input.end();
  assert.equal(result.turns, 2);
  assert.equal(clears, 1);
  assert.match(transcript, /Você  revise sample\.txt/);
  assert.match(transcript, /Auto · perfil escolhido ao enviar/);
  assert.match(transcript, /Modelo a definir\s+·\s+Provedor a definir\s+·\s+Effort a definir/);
  assert.match(transcript, /Respondendo: revisor\s+·\s+Modelo modelo-teste\s+·\s+Provedor OpenAI · Codex\s+·\s+Effort high/);
  assert.match(transcript, /Último turno: revisor\s+·\s+Modelo modelo-teste/);
  assert.match(transcript, /╭ Modelo modelo-teste\s+·\s+Provedor OpenAI · Codex\s+·\s+Effort high/);
  assert.match(transcript, /Thinking · resumo do provedor/);
  assert.equal(transcript.match(/Resumo simulado do provedor\./g)?.length, 1);
  assert.match(transcript, /120 tokens no turno/);
  assert.match(transcript, /240 tokens na sessão/);
  assert.match(transcript, /Cota: 78% livre/);
  assert.match(transcript, /Retomou o turno anterior/);
  assert.match(transcript, /Codex · 5 h\s+│ 78%/);
});


test('chat administra agents, permissões e worktrees sem enviar tarefas ao engine', async (t) => {
  const cwd = await repository(t);
  const { input, output, text } = session([
    '/agents',
    '/permissions revisor',
    '/permissions revisor knowledge both',
    '/permissions revisor worktree read-only',
    '/worktree create scratch',
    '/worktrees',
    '/worktree remove scratch',
    '/sair',
  ]);
  const result = await chatCommand({ cwd, input, output });
  assert.equal(result.turns, 0);
  assert.match(text(), /revisor \| role=reviewer \| engine=codex \| model=default/);
  assert.match(text(), /knowledge=both/);
  assert.match(text(), /worktree=read-only/);
  assert.match(text(), /Worktree criada: worktrees\/scratch/);
  assert.match(text(), /Worktree removida: worktrees\/scratch/);
  assert.equal(text().includes('AGENT_POLICY_UNSUPPORTED'), false);
});

test('chat lista opções e altera engine e modelo de um perfil', async (t) => {
  const cwd = await repository(t);
  const { input, output, text } = session([
    '/agent options',
    '/agent config revisor',
    '/agent config revisor model modelo-teste',
    '/agent config revisor engine claude',
    '/agent config revisor model sonnet',
    '/agent config revisor effort xhigh',
    '/agents',
    '/sair',
  ]);
  const result = await chatCommand({ cwd, input, output });
  assert.equal(result.turns, 0);
  assert.match(text(), /codex\s+default \| <model-id>/);
  assert.match(text(), /claude\s+default \| sonnet \| opus \| haiku/);
  assert.match(text(), /opencode\s+default \| <provider>\/<model>/);
  assert.match(text(), /effort\s+low \| medium \| high \| xhigh/);
  assert.match(text(), /revisor \| engine=codex \| model=default/);
  assert.match(text(), /Modelo redefinido para o padrão do novo engine/);
  assert.match(text(), /revisor \| engine=claude \| model=sonnet \| effort=xhigh/);
  const saved = await readFile(join(cwd, 'agents/revisor/agent.yaml'), 'utf8');
  assert.match(saved, /engine: claude/);
  assert.match(saved, /model: sonnet/);
  assert.match(saved, /reasoningEffort: xhigh/);
});
