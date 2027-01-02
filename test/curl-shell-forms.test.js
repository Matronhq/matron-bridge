import { describe, expect, it } from 'vitest';
import { redactProtocolSecrets } from '../lib/protocol-secret-redaction.js';
import { createPublishRedactor } from '../lib/redact.js';

const SECRET = ['Fixture', 'Secret', '99'].join('');
const LOGIN = `alice:${SECRET}`;
const COOKIE = `sid=${SECRET}`;
const modes = [false, true].flatMap(roomText => {
  const redact = createPublishRedactor({ env: {}, roomText });
  const name = roomText ? 'room' : 'chat';
  return [
    [name, redact],
    [`${name} JSON`, text => {
      const safe = JSON.parse(redact(JSON.stringify({ body: text, next: 'outer ordinary' })));
      expect(safe.next).toBe('outer ordinary');
      return safe.body;
    }],
  ];
});

describe.each(modes)('curl logins in other shell spellings (%s)', (_mode, redact) => {
  const masks = text => {
    const safe = redact(`${text}\nordinary next line`);
    expect(safe).not.toContain(SECRET);
    expect(safe).toContain('\nordinary next line');
  };

  it.each(['c\\url', 'cu"rl"', '\'cu\'rl', '"c"url', 'c\'\'url', '/usr/bin/c\\url', '"cu"\'rl\''])('reads %s as curl', command => {
    for (const option of [`-u ${LOGIN}`, `--user "${LOGIN}"`, `-sSu${LOGIN}`, `-b ${COOKIE}`]) {
      masks(`${command} ${option} https://h.example`);
      masks(`Before; ${command} https://h.example ${option}`);
    }
  });

  it.each(['cat <<<', 'cat<<<', 'cat <<< ', 'tee x <<<'])('reads the options a here-string emits: %s', command => {
    for (const quote of ['"', "'"]) {
      for (const option of [`--user ${LOGIN}`, `-u ${LOGIN}`, `-s -u${LOGIN}`, `-b ${COOKIE}`, `--cookie=${COOKIE}`]) {
        masks(`curl $(${command}${quote}${option}${quote}) https://h.example`);
      }
    }
  });

  it.each(['echo', 'printf --', 'printf %s'])('reads a cookie that %s emits', command => {
    for (const option of [`-b ${COOKIE}`, `--cookie ${COOKIE}`, `'-b ${COOKIE}'`, `-b "${COOKIE}"`]) {
      masks(`curl $(${command} ${option}) https://h.example`);
      masks(`curl \`${command} ${option}\` https://h.example`);
    }
  });

  it.each([
    `{-u,${LOGIN}}`, `{--user,${LOGIN}}`, `{-s,-u,${LOGIN}}`, `{-d,x,--user,"${LOGIN}"}`, `{-u${LOGIN},-s}`, `{-s,-u} ${LOGIN}`,
    `{-u ${LOGIN}`, `{--user ${LOGIN}`, `{-b,${COOKIE}}`,
  ])('reads options in braces: %s', options => masks(`curl ${options} https://h.example`));

  it.each(['echo -u', 'echo -s --user', 'printf %s -u', 'cat <<< "-s -u"', 'test -n "$U" && echo -u', 'echo {-s,-u}'])(
    'reads the value after an option that %s emits', command => {
      masks(`curl $(${command}) ${LOGIN} https://h.example`);
      masks(`curl -s \`${command}\` "${LOGIN}" https://h.example`);
    });

  it.each([
    `{-b,jar.txt,-u,${LOGIN}}`, `{-u,bob,-b,${COOKIE}}`, `{-b,a=b,-u} ${LOGIN}`, `{-u,bob:x,-b} ${COOKIE}`,
    `$(echo '-b jar.txt -u ${LOGIN}')`, `$(cat <<< "-u bob -b ${COOKIE}")`, `$(echo {-b,a=b,-u} ${LOGIN})`, `$(echo '-b a=b -u' ${LOGIN})`,
  ])('reads every option in one word: %s', options => masks(`curl ${options} https://h.example`));

  it.each([
    `echo '--data=x -u'`, 'echo $(echo -u)', 'echo -s $(printf -- -u)', 'echo `echo --user`', 'echo -u; true',
    '/bin/echo -u', '/usr/bin/printf -- --user', 'echo x; echo -u',
  ])('reads the option that $(%s) emits last', command => {
    masks(`curl $(${command}) ${LOGIN} https://h.example`);
    masks(`curl ""$(${command}) ${LOGIN} https://h.example`);
    masks(`curl $(${command.replace(/--user|-u/, '-b')}) ${COOKIE} https://h.example`);
  });

  it('reads an emitted option after text that joins an earlier word', () => {
    masks(`curl x$(echo a -u) ${LOGIN}`);
    masks(`curl x$(echo a $(echo -u)) ${LOGIN}`);
  });

  it.each([
    '${EMPTY}$(echo -u)', '${EMPTY:-}$(echo -u)', '$1$(echo -u)', '$@$(echo -u)', '$$$(echo -u)', 'x$EMPTY$(echo -u)',
    '$(true)$(echo -u)', '`true`$(echo -u)', '$EMPTY$(echo -u)', '"$EMPTY"$(echo -u)', '$(echo $(true)$(echo -u))',
    "x$(echo 'a ')$(echo -u)", "x$(echo $(echo 'a ')$(echo -u))",
  ])('reads an emitted option after another expansion: %s', emitted => masks(`curl ${emitted} ${LOGIN}`));

  it.each([
    '$(echo -u)$(true)', '$(echo -u)`true`', '$(echo -u)$EMPTY', '$(echo -u)"$EMPTY"', '$(echo -u)${EMPTY:-}$(true)', '$(echo -u)$(echo)',
    '$(echo -u)$(echo -n)', '$(echo $(echo -u)$(true))', '$(echo -u)$(echo $(true) $EMPTY)', '$(cat <<< "$(echo -u)")', '${A:-${B}}$(echo -u)',
    '$(echo -n -u)', "$(printf '%s\\n' -u)",
  ])('reads an emitted option that other expansions may leave alone: %s', emitted => {
    masks(`curl ${emitted} ${LOGIN}`);
    masks(`curl ${emitted.replace('-u', '-b')} ${COOKIE}`);
  });

  it.each([
    "x$(echo '' -u)", "x$(echo -n '' -u)", "x$(echo ' -u')", 'x$(echo -e -u)', 'x$(echo; echo -u)', "x$(printf ' '; echo -u)",
    "x$(printf ' %s' -u)", "x$(printf '\\n%s' -u)", "x$(printf '%s %s' '' -u)", "x$(printf '%s\\n' %s -u)", "x$(printf '%s\\n' -- -u)",
    "x$(sed 's/^/ /' <<< -u)", 'x$(true && echo -u)',
  ])('reads an emitted option that other output may separate from text before it: %s', emitted => {
    masks(`curl ${emitted} ${LOGIN}`);
    masks(`curl ${emitted.replace('-u', '-b')} ${COOKIE}`);
  });

  it.each([
    "$(printf '\\t')", "$(echo -e '\\n')", "$(printf ' ' x)", "$(printf '' x)", '$(echo x >/dev/null)', '$(false && echo x)',
    '$(echo x | true)', '$(read a <<< x)', '$(printf -v a x)', '$(echo {,})',
  ])('reads an emitted option before output that may be empty: %s', after => {
    masks(`curl $(echo -u)${after} ${LOGIN}`);
    masks(`curl $(echo -b)${after} ${COOKIE}`);
  });

  it.each([
    '${A:-${B:-${C}}}$(echo -u)', '$(echo -u)${A:-${B:-${C}}}', 'x${A:-${B:-${C}}}$(echo -u)', '${A:-"}"}$(echo -u)', '${A:-"}x"}$(echo -u)',
    '${A:-$(echo -u)}', '${A:-$(true)}$(echo -u)', '{x,}$(echo -u)', '$(echo -u){x,}', '{-s,$(echo -u)}', '{x,$EMPTY}$(echo -u)',
  ])('reads an emitted option beside braces that may expand: %s', emitted => {
    masks(`curl ${emitted} ${LOGIN}`);
    masks(`curl ${emitted.replace('-u', '-b')} ${COOKIE}`);
  });

  it.each(['$(echo -u 2>/dev/null)', '$(echo -u 2> /dev/null)', '$(echo $(echo -u) 2>/dev/null)', '$(echo -u >&1)', '$(echo >&1 -u)', '`printf %s -u 2>/dev/null`'])(
    'reads an emitted option beside a redirection: %s', emitted => {
      masks(`curl ${emitted} ${LOGIN}`);
      masks(`curl ${emitted.replace('-u', '-b')} ${COOKIE}`);
    });

  it.each([
    'x$(echo -u)', '$(true)x$(echo -u)', '$(echo -u)x', '$(echo -u)$(true)x', '$(echo -u)$(echo x)', '$(echo -u)x$EMPTY', 'x$(printf %s -u)', 'x$(printf -- -u)', "x$(printf '%s\\n' -u)",
    'x$(echo -n -u)', '{x}$(echo -u)', "'{x}'$(echo -u)", '${EMPTY}x$(echo -u)', '"$EMPTY"/$(echo -u)', '$EMPTY/$(echo -u)',
    'x$(echo $(echo -u))', '$(echo -u; echo x)', '$(echo $(echo -u) x)', '$(myecho -u)',
    `$(echo '-u ${LOGIN} -d')`, `$(echo '-d -u' x)`,
  ])('keeps an ordinary argument after %s', emitted => {
    expect(redact(`curl ${emitted} note:visible https://h.example`)).toContain(' note:visible https://h.example');
  });

  it('keeps the argument of another option emitted after a login', () => {
    const safe = redact(`curl $(echo '-u ${LOGIN} -d' note:visible)`);
    expect(safe).not.toContain(SECRET);
    expect(safe).toContain('note:visible');
  });

  it.each(["$'-u'", '$"-u"', "$'--user'", '$"--user"', "-$'u'"])('reads the dollar-quoted option %s', option => {
    masks(`curl ${option} ${LOGIN} https://h.example`);
    masks(`curl ${option} $'${LOGIN}' https://h.example`);
    masks(`curl -s $'it\\'s' ${option} ${LOGIN} https://h.example`);
  });

  it.each(['> https://h.example/out', '>https://h.example/out', '2> C:\\logs\\out', '> "https://h.example/a b"', `> ${LOGIN}`, '> out 2> https://h.example/e'])(
    'finds the login after the redirection %s', redirection => {
      for (const option of ['-u', '--user', '--proxy-user']) masks(`curl ${option} ${redirection} ${LOGIN} https://h.example`);
    });

  it.each(['-u', '-d', '{-d,x,-u', '--user'])('still reads a cookie option right after %s', option => {
    masks(`curl ${option} -b ${COOKIE} https://h.example`);
    masks(`curl ${option} --cookie=${COOKIE} https://h.example`);
  });

  it.each([
    `curl -u -b'${LOGIN}' https://h.example`, `curl -u > https://h.example/o"${LOGIN}" https://h.example`,
    `curl {-d,x,-u"$X"} -- -u ${LOGIN}`, `'curl'cu"rl" -u ${LOGIN} https://h.example`,
    `curl cu"rl"< -sSu "${LOGIN}" x`, `curl -s > -u ${LOGIN} x`, `curl "a"cu"rl"-b --user "${LOGIN}"`, `curl -b $'-u'${COOKIE} x`,
    `curl -u > -ubob '${LOGIN}' x`, `curl --cookie > {-u ${COOKIE} x`,
    `curl -u <<< -ubob\`x\` -sSu ${LOGIN} x`, `curl {-d,x,-u -d -- -b ${COOKIE} x`,
    `curl $'-u'> -b "${COOKIE}" x`, `curl $'-d' -d -- -u ${LOGIN} x`, `curl --data >> {--user, > 'bob:x' -- -u ${LOGIN}`,
    `curl {--user, \`curl --user -b curl \`printf x\` -sSu "${LOGIN}"`,
  ])('keeps the stricter reading of %s', masks);

  it('keeps the address after a redirection to a login', () => {
    expect(redact(`curl -u > ${LOGIN} https://h.example/a`)).toMatch(/ https:\/\/h\.example\/a$/);
  });

  it.each([
    `\`curl -d \`printf x\` -u ${LOGIN}\``, `Run \`curl -d \`date\` -u ${LOGIN} https://h.example\` now`,
    `\`curl -d \`printf x\` -d \`printf y\` --user ${LOGIN}\``, `\`curl \`printf x\` -b ${COOKIE}\``,
  ])('reads past a nested backtick span: %s', masks);

  it.each([
    `it's curl -d 'x curl -u ${LOGIN} y' -u bob:other99Word`,
    `don't curl -d x; curl -u ${LOGIN} https://h.example; won't curl -u bob:other99Word`,
  ])('checks a command inside an earlier open quote: %s', masks);

  it.each([
    'chown alice:staff file', 'docker run -u 1000:1000 img', 'git push -u origin main:main', 'The c\\url{x} macro takes -u a:b',
    'echo {-u,a:b} done', 'curl https://{a,b}.example/x', 'curl {a,b}:80/x', 'curl $(cat <<< "-o out:1.txt") https://h.example',
    'curl -u > out.txt', 'Run `curl -d x` then `docker run -u 1000:1000 img`', 'Use `curl -s`, or `id -u a:b`.',
    'curl $(echo -b cookies.txt) https://h.example', "curl $'-o' out:1 https://h.example", 'curl {-o,out:1} https://h.example',
    'curl $(git checkout -b feature) https://h.example', 'curl $(id -u) https://h.example/a', 'curl -s $(id -u) -o out:1 x',
    'c\\\\url -u a:b', 'c\\"url -u a:b', "c\\'url -u a:b",
  ])('keeps ordinary text: %s', text => expect(redact(text)).toBe(text));
});

// Each of these re-read the rest of the text for every command in it.
it.each(["'curl' ", "'cu'rl ", '`curl `x` ', 'curl {-u '])('reads repeated %s in time that grows with its length', fragment => {
  const time = size => {
    const text = `curl ${fragment.repeat(Math.ceil(size / fragment.length))}`;
    const started = performance.now();
    redactProtocolSecrets(text, () => 'x');
    return performance.now() - started;
  };
  time(5_000);
  expect(time(80_000)).toBeLessThan(5_000);
});
