import { describe, expect, it } from 'vitest';
import { createPublishRedactor } from '../lib/redact.js';

const SECRET = ['demo', 'Value', '42'].join('');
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
const shown = text => text.replace(/\[REDACTED:secret-key:[a-f0-9]{8}\]/g, '<mask>');

const settled = ['password', 'token', 'api_key', 'DB_PASSWORD', 'passphrase', 'Authorization'];
const ambiguous = ['session', 'auth', 'cookie'];
const byValue = ['clientSecret', 'accessToken', 'sid', 'pwd', 'API key'];
const names = [...settled, ...ambiguous, ...byValue];

describe.each(modes)('a value on a later line (%s)', (mode, redact) => {
  // A JSON field can keep the lines after such a value masked too.
  const raw = !mode.endsWith('JSON');

  it.each(names)('masks the word alone below %s', name => {
    for (const newline of ['\n', '\r\n', '\n\n', '\n  ', '\n\t']) {
      const text = `Here it is, ${name}:${newline}${SECRET}\nThen ordinary words follow.`;
      expect(redact(text)).not.toContain(SECRET);
      if (raw) expect(redact(text)).toContain('\nThen ordinary words follow.');
    }
    for (const label of [`${name} =`, `**${name}:**`, `**${name}**:`, `\`${name}\`:`]) expect(redact(`${label}\n${SECRET}`)).not.toContain(SECRET);
    for (const value of [`\`${SECRET}\``, `"${SECRET}"`, `'${SECRET}'`, `**${SECRET}**`, `${SECRET}.`, `Bearer ${SECRET}`, `Basic ${SECRET}`]) {
      expect(redact(`${name}:\n${value}\nnext line here`)).not.toContain(SECRET);
    }
  });

  it.each(names)('masks a base64 value and its padding below %s', name => {
    for (const value of ['aB3dE5fG7hI9jK1lM3nO5w==', 'aB3dE5fG7hI9jK1lM3nO5wx=', 'aB3dE5fG7hI9jK1lM3nO5wxy',
      'aB3dE5f-hI9jK1_M3nO5wx=', 'ab12cd34ef56ab7=', 'demoValue42=', 'aBcDeFgHiJkLmNo=', 'kXvQpLmZrTbNwYc=']) {
      for (const row of [value, `- ${value}`, `\`${value}\``, `\`\`\`\n${value}\n\`\`\``]) expect(redact(`${name}:\n${row}\nnext line here`)).not.toContain(value.replace(/=+$/, ''));
    }
  });

  it.each(names)('masks a list item, a quoted line and a code block below %s', name => {
    for (const row of ['- ', '* ', '+ ', '\u2022 ', '> ', '1. ', '2) ', '> - ', '```\n', '```text\n', '~~~\n', '\n```sh\n', '```\n  ']) {
      const text = `${name}:\n${row}${SECRET}\n\`\`\`\nThen ordinary words follow.`;
      expect(redact(text)).not.toContain(SECRET);
      if (raw) expect(redact(text)).toContain('\nThen ordinary words follow.');
    }
  });

  it.each(names)('keeps ordinary text below %s', name => {
    for (const row of ['The next line is ordinary prose 42 times.', '- it refreshes every 24 hours\n- it lives in the vault', 'name: value2', '- name: value2']) {
      const text = `About the ${name}:\n${row}`;
      expect(redact(text)).toBe(text);
    }
  });

  // A JSON field keeps its stricter reading of a word alone below a label.
  it.runIf(raw).each([...settled, ...ambiguous])('keeps names and short words alone below %s', name => {
    for (const row of ['2027-01-02T10:00:00Z', 'https://h.example/docs/page2', '```js\nconst total = count1 + 1;\n```', '- lib/redact2.js\n- lib/other3.js', 'required', '- `createPublishRedactor`\n- `loadConfig`', '- createPublishRedactor()', 'process.env.STORED_VALUE', 's3Bucket:\n  name: files', 'S3_BUCKET2=', '- string',
      '192.168.1.10', '192.168.1.10:8080', 'db2.example.com:5432', 'localhost:8080', 'node3.box.example.com', 'user42@example.com', '- user42@mail.example.com', '<redacted>', '{', '---', '```\n{\n```']) {
      const text = `${name}:\n${row}`;
      expect(redact(text)).toBe(text);
    }
  });

  it.runIf(raw).each([...settled, ...ambiguous])('keeps an address or a file in a sentence below %s', name => {
    for (const value of ['192.168.1.10', '192.168.1.10:8080', 'db2.example.com:5432', 'localhost:8080', 'node3.box.example.com', 'user42@example.com', 'https://h2.example.com/docs', 'lib/redact2.js',
      'User42@Example.com', 'Alice.Jones42@Mail.Example.com', 'USER42@EXAMPLE.COM', 'Host1.Example.com:8080', 'HOST1.EXAMPLE.COM:8080', 'Node3.Box.Example.com']) {
      for (const row of [`${value}.`, `${value},`, `${value}!`, `(${value})`, `(${value}).`, `<${value}>`, `<${value}>.`, `[${value}]`]) {
        const text = `${name}:\n${row}\nnext line here`;
        expect(redact(text)).toBe(text);
      }
    }
  });

  it.each(names)('masks a value that only resembles an address below %s', name => {
    for (const value of ['db01:5432', 'alice:demoValue42', 'aB3dE5fG7.hI9jK1lM3.nO5wxYz', 'demoValue42@home', 'demo:Value42@example.com']) expect(redact(`${name}:\n${value}\nnext line here`)).not.toContain(value);
  });

  it.runIf(raw).each([...settled, ...ambiguous])('keeps an empty assignment below %s', name => {
    for (const row of ['STORED_VALUE=', 'STORED_LONGER_VALUE=', 'K8S_STORED_VALUE_2=', '_STORED_VALUE=', 'stored_value2=', 'app.stored-longer.value=', 'storedValueId=', 'StoredValueURL=', 'storedvalue=']) {
      const text = `${name}:\n${row}\nnext line here`;
      expect(redact(text)).toBe(text);
    }
  });

  it('masks the header fields on the line below an authorization label', () => {
    for (const label of ['Authorization:', '**Authorization:**', 'Proxy-Authorization:']) {
      for (const fields of ['Digest username="alice"', 'digest username="alice"', 'Digest username = "alice"', 'HMAC id="a"', 'hawk id = "a"', 'AWS4-HMAC-SHA256 Credential=a/b', 'Custom-Scheme id=a']) {
        const text = `${label}\n${fields}, response="${SECRET}"\nnext line here`;
        expect(redact(text)).not.toContain(SECRET);
        if (raw) expect(redact(text)).toContain('next line here');
      }
    }
    for (const code of ['const total = count1', 'let token2Count = 1', 'digest = sha256(body2)']) if (raw) expect(redact(`Authorization:\n${code}`)).toBe(`Authorization:\n${code}`);
  });
});

describe.each(modes)('a name in escaped quotes (%s)', (mode, redact) => {
  it.each([...settled, ...ambiguous, 'clientSecret', 'accessToken', 'sid', 'pwd', 'API key'])('masks the value of a quoted %s', name => {
    for (const quote of ['"', '\\"', '\\\\\\"', "\\'"]) {
      const key = `${quote}${name}${quote}`;
      for (const text of [
        `${key}: ${quote}${SECRET}${quote}`, `${key}:${quote}${SECRET}${quote}`, `${key} = ${quote}${SECRET}${quote}`, `Set ${key}: ${SECRET}`,
        `log {${quote}user${quote}: ${quote}alice${quote}, ${key}: ${quote}${SECRET}${quote}, oops`,
        `**${key}:** ${quote}${SECRET}${quote}`,
      ]) expect(redact(text)).not.toContain(SECRET);
    }
  });

  it.each([...settled, 'clientSecret', 'accessToken'])('masks a plain word in quotes after a quoted %s', name => {
    for (const quote of ['"', '\\"', '\\\\\\"']) {
      const text = `log {${quote}user${quote}: ${quote}alice${quote}, ${quote}${name}${quote}: ${quote}fixtureletters${quote}, ${quote}count${quote}: 3, oops`;
      // A header without escapes owns the rest of its line.
      if (name === 'Authorization' && quote === '"') expect(redact(text)).not.toContain('fixtureletters');
      else expect(shown(redact(text))).toBe(text.replace('fixtureletters', '<mask>'));
    }
  });

  it.each(['password', 'clientSecret'])('masks each quoted value and keeps the text around it: %s', name => {
    const text = `see "x", "${name}": "${SECRET}" and "token": "fixtureletters", "user": "alice" for more`;
    const safe = redact(text);
    expect(safe).not.toMatch(/demoValue42|fixtureletters/);
    expect(safe).toMatch(/^see "x", ".*alice" for more$/);
  });

  it.each([...settled, ...ambiguous])('reads past an apostrophe in the value of a quoted %s', name => {
    for (const quote of ['"', '\\"', '\\\\\\"']) for (const value of [`'it's ${SECRET}'`, `'it's' ${SECRET}`, `'don't-${SECRET}'`]) {
      const text = `log {${quote}${name}${quote}: ${value}, ${quote}user${quote}: ${quote}alice${quote}, oops`;
      expect(redact(text)).not.toContain(SECRET);
    }
  });

  it.each(settled.filter(name => name !== 'Authorization'))('joins the lines of an unquoted value after a quoted %s', name => {
    for (const quote of ['"', '\\"', '\\\\\\"']) for (const newline of ['\n', '\r\n']) {
      for (const value of [`abc\\${newline}${SECRET}`, `a\\${newline}b\\${newline}${SECRET}`, `\\${newline}${SECRET}`]) {
        const text = `${quote}${name}${quote}: ${value}\necho done here`;
        expect(redact(text)).not.toContain(SECRET);
        expect(redact(text)).toContain('\necho done here');
      }
    }
  });

  it('keeps an ordinary session and the fields after it', () => {
    if (!mode.startsWith('room')) return;
    const text = 'log {\\"session\\": \\"it is fine\\", \\"id\\": \\"demoValue42\\", oops';
    expect(redact(text)).toBe(text);
  });

  it('keeps quoted ordinary names and empty values', () => {
    for (const text of ['log {"user": "alice", "count": 3, oops', 'log {"password": "", "count": 3, oops', 'log {\\"user\\": \\"alice\\", \\"count\\": 3, oops']) {
      expect(redact(text)).toBe(text);
    }
  });
});

describe.each(modes)('a quoted name inside emphasis (%s)', (mode, redact) => {
  it.each(names)('masks the value after an emphasized and quoted %s', name => {
    for (const quote of ['"', "'"]) for (const [open, close] of [['**', '**'], ['`', '`'], ['*', '*'], ['_', '_'], ['**`', '`**']]) {
      for (const value of [SECRET, `"${SECRET}"`, `\`${SECRET}\``]) {
        const text = `- ${open}${quote}${name}${quote}${close}: ${value}\nnext line here`;
        expect(redact(text)).not.toContain(SECRET);
        expect(redact(text)).toContain('\nnext line here');
      }
    }
  });

  it('keeps a description after an emphasized and quoted name', () => {
    for (const name of names) for (const text of [`- \`"${name}"\`: required, a string`, `- **"${name}"**: see docs/page2.md`, `- **'${name}'**: refreshes every hour`]) expect(redact(text)).toBe(text);
  });
});

describe.each(modes)('a value after a line continuation (%s)', (mode, redact) => {
  // A JSON field can keep the lines after such a value masked too.
  const raw = !mode.endsWith('JSON');

  it.each(names.filter(name => !name.includes(' ')))('joins the lines of a value given to %s', name => {
    for (const newline of ['\n', '\r\n']) {
      for (const text of [`${name}=\\${newline}${SECRET}`, `export ${name}=\\${newline}  ${SECRET}`, `${name}: \\${newline}${SECRET}`, `curl -H "${name}: \\${newline}${SECRET}" x`]) {
        expect(redact(`${text}${newline}echo done here`)).not.toContain(SECRET);
        expect(redact(`${text}${newline}echo done here`)).toContain(`${newline}echo done here`);
      }
    }
  });

  it.each(['password', 'TOKEN', 'api_key', 'DB_PASSWORD'])('joins a split value given to %s', name => {
    for (const text of [`${name}: two words\\\n${SECRET}`, `${name}: two words\\\nand more\\\n${SECRET}`, `\\"${name}\\": two words\\\n${SECRET}`, `${name}=abc\\\n${SECRET}`, `${name}=a\\\nb\\\n${SECRET}`, `${name}=abc\\\\\\\n${SECRET}`]) {
      expect(redact(`${text}\necho done here`)).not.toContain(SECRET);
      expect(redact(`${text}\necho done here`)).toContain('\necho done here');
    }
  });

  it.each(['password', 'TOKEN', 'api_key', 'DB_PASSWORD'])('joins the line after a quoted value given to %s', name => {
    for (const value of ['\\"abc\\"', '"abc"', '"abc"def']) {
      for (const text of [`\\"${name}\\": ${value}\\\n${SECRET}`, `"${name}": ${value}\\\n${SECRET}`, `${name}=${value}\\\n${SECRET}`, `\\"${name}\\": ${value}\\\nab\\\n${SECRET}`]) {
        expect(redact(`${text}\necho done here`)).not.toContain(SECRET);
        if (raw) expect(redact(`${text}\necho done here`)).toContain('\necho done here');
      }
    }
  });

  it.each(['password', 'TOKEN', 'api_key', 'DB_PASSWORD'])('joins the line after a quoted or escaped space given to %s', name => {
    for (const value of ['abc"two words"', "abc'two words'", 'abc\\ def', '"abc"\'d e\'']) expect(redact(`${name}=${value}\\\n${SECRET}\necho done here`)).not.toContain(SECRET);
  });

  it.each(['--sid', '--pwd', '--session', '--client-secret'])('reads the whole joined argument of %s', flag => {
    for (const value of ['"abc"', "'ab'", '"abc def"', '\\\n  "abc"']) {
      const text = `tool ${flag} ${value}\\\n${SECRET} --port 80`;
      expect(redact(text)).not.toContain(SECRET);
      expect(redact(text)).toContain(' --port 80');
    }
    if (/^--(?:sid|pwd)$/.test(flag)) expect(redact(`tool ${flag} "main"\\\n --port 80`)).toContain('main');
  });

  it.runIf(!raw).each(['--password', '--token', '--api-key', '--passphrase'])('keeps all of a joined argument of %s masked in JSON', flag => {
    for (const rest of [`\\\\\n${SECRET}`, `"abc"${SECRET}`, `"abc"\n${SECRET}`, `ab1cd2ef\n${SECRET}`]) expect(redact(`tool ${flag} \\\n\\\n${rest} --port 80`)).not.toContain(SECRET);
  });

  it.each(['--password', '--token', '--api-key', '--passphrase', '--client-secret'])('masks an argument of %s split over several lines', flag => {
    for (const newline of ['\n', '\r\n']) {
      for (const text of [`tool ${flag} \\${newline}\\${newline}${SECRET} --port 80`, `tool ${flag} \\${newline}  \\${newline}  \\${newline}  ${SECRET} --port 80`, `tool ${flag}=\\${newline}\\${newline}"${SECRET}" --port 80`,
        `tool ${flag} ab1cd2ef\\${newline}${SECRET} --port 80`, `tool ${flag} \\${newline}  ab1cd2ef\\${newline}${SECRET} --port 80`, `tool ${flag} \\${newline}  ab1cd2ef\\${newline}gh\\${newline}${SECRET} --port 80`,
        `tool ${flag} "ab1cd2ef"\\${newline}${SECRET} --port 80`, `tool ${flag} \\${newline}  "ab1cd2ef"\\${newline}${SECRET} --port 80`]) {
        expect(redact(text)).not.toContain(SECRET);
        expect(redact(text)).toContain(' --port 80');
      }
    }
  });

  it.each(['--password', '--token', '--api-key', '--passphrase', '--client-secret'])('masks the argument of %s on the next line', flag => {
    for (const newline of ['\n', '\r\n']) {
      for (const text of [`tool ${flag} \\${newline}  ${SECRET} --port 80`, `tool ${flag}=\\${newline}${SECRET} --port 80`, `tool ${flag} \\${newline}  "${SECRET}" --port 80`]) {
        expect(redact(text)).not.toContain(SECRET);
      }
      expect(redact(`tool ${flag} \\${newline}  ${SECRET} --port 80`)).toContain(' --port 80');
    }
  });

  it.runIf(raw)('keeps the next argument of a command', () => {
    for (const text of ['TOKEN=<mask> \\\n  ./run --port 80', 'tool --password <mask> \\\n  --port 80', 'tool --password <mask> \\\n  run2tests --port 80']) {
      expect(shown(redact(text.replace('<mask>', SECRET)))).toMatch(/--port 80$/);
    }
    // A space before the backslash ends the argument, so the next line is separate.
    for (const text of ['curl -H "X-Api-Key: <mask>" \\\n  https://h.example/docs', 'token: <mask> two words \\\n  more of it', 'TOKEN=<mask> ./run \\\n  --port 80',
      // So does a space earlier on the line, when = is attached to the name.
      'TOKEN=<mask> ./run\\\n  --port 80', 'TOKEN=\\\n<mask> ./run\\\n  --port 80', 'password=<mask> ./run\\\n  --port 80', 'tool --password <mask>\\\n  --port 80', 'tool --password "<mask>"\\\n  --port 80',
      'TOKEN="<mask>" OTHER=1 ./run\\\n  --port 80', 'TOKEN=\\"<mask>\\" OTHER=1 ./run\\\n  --port 80', 'password: "<mask>" OTHER=1 ./run\\\n  --port 80', '\\"password\\": \\"<mask>\\" OTHER=1 ./run\\\n  --port 80', 'tool --password <mask>\\\n  run2tests --port 80']) {
      expect(redact(text.replace('<mask>', SECRET))).toContain(text.slice(text.lastIndexOf('\n')));
    }
    for (const text of ['tool --no-password \\\n  --port 80', 'tool --password \\\n  --port 8080', `tool --password-stdin \\\n  registry2.example.com`]) {
      expect(redact(text)).toContain(text.split('\n')[1].trim());
    }
    expect(redact('echo done \\\\\nordinary2 words')).toBe('echo done \\\\\nordinary2 words');
    expect(shown(redact(`password=abc\\\\\nordinary2 words`))).toBe('password=<mask>\nordinary2 words');
  });
});

describe.each(modes)('a session ID containing a backslash (%s)', (mode, redact) => {
  it.each(['sid', 'connect.sid'])('masks the query parameter %s', name => {
    for (const text of [`https://h.example/?${name}=main\\${SECRET}&view=all`, `see ?a=1&${name}=main\\${SECRET}`, `https://h.example/?${name}=${SECRET}\\main&view=all`]) {
      expect(redact(text)).not.toContain(SECRET);
    }
    expect(redact(`https://h.example/?${name}=main\\${SECRET}&view=all`)).toContain('&view=all');
    expect(redact(`https://h.example/?${name}=main\\section&view=all`)).toBe(`https://h.example/?${name}=main\\section&view=all`);
  });
});

describe('speed of the later-line checks', () => {
  // A log cut off in the middle of an object still has complete ones after it.
  it.each(modes)('checks a cut-off log within the work limit (%s)', (mode, redact) => {
    const row = (index, cut) => `${index} {"kind": "step", "name": "row${index}", "args": {"id": "a${index}", "token": {"$ref": "box.token"}, "done": ${cut ? 'tr' : 'true}}'}`;
    for (const [count, cut] of [[60, index => index === 0], [8, index => index % 3 === 0]]) {
      const text = Array.from({ length: count }, (_, index) => row(index, cut(index))).join('\n');
      expect(redact(text)).toContain(`${count - 1} {"kind": "step"`);
    }
  });

  it.each(['password:\n', 'password=\\\n', 'password=a\\\n', '\\"password\\": ', '\\', '**"password"**: ', 'password:\n- ', 'tool --password \\\n', 'password:\n```\n', 'password=password=a'])(
    'stays linear for repeated %j', unit => {
      for (const [, redact] of modes) {
        const time = size => {
          const text = unit.repeat(Math.ceil(size / unit.length));
          const started = performance.now();
          try { redact(text); } catch (error) { expect(error.message).toMatch(/work limit/); }
          return performance.now() - started;
        };
        time(20_000);
        expect(time(100_000)).toBeLessThan(1500);
      }
    });
});
