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

// Any value these are given is a credential.
const settledNames = ['passphrase', 'PASSPHRASE', 'key_passphrase', 'DB_PWD', 'privatekey', 'accesskey', 'secretkey', 'PRIVATEKEY', 'apiKey', 'APIKey'];
// Code uses these for variables, so an unquoted value can be an expression.
const camelNames = [
  'dbPwd', 'dbPassword', 'rootPasswd', 'keyPassphrase', 'dbToken', 'clientSecret', 'accessToken', '_authToken', 'config.accessToken',
  'privateKey', 'accessKey', 'signingKey', 'DBPassword', 'SecretAccessKey',
];
const strictNames = [...settledNames, ...camelNames];
// These also name ordinary things: a folder, a section, a menu shortcut.
const shapedNames = ['pwd', 'PWD', 'sid', 'connect.sid', 'jsessionid', 'JSESSIONID', 'PHPSESSID',
  'API key', 'api key', 'Private key', 'access key', 'Secret key'];

describe.each(modes)('credential names (%s)', (mode, redact) => {
  it.each([...strictNames, ...shapedNames])('masks a value given to %s', name => {
    expect(shown(redact(`${name}: ${SECRET}`))).toBe(`${name}: <mask>`);
    expect(shown(redact(`${name}=${SECRET}\nnext line`))).toBe(`${name}=<mask>\nnext line`);
    expect(shown(redact(`${name}="${SECRET}" next`))).toBe(`${name}="<mask>" next`);
    expect(redact(`Before, ${name}: '${SECRET}' after`)).not.toContain(SECRET);
    expect(redact(`**${name}:** ${SECRET}\nnext line`)).not.toContain(SECRET);
    expect(redact(`**${name}:** ${SECRET}\nnext line`)).toContain('\nnext line');
  });

  it.each(['password', 'token', 'api_key', ...strictNames, ...shapedNames])('masks a credential after an emphasized %s', name => {
    expect(shown(redact(`- **${name}**: \`${SECRET}\` for staging\nnext line`))).toBe(`- **${name}**: \`<mask>\` for staging\nnext line`);
    expect(shown(redact(`\`${name}\`: "${SECRET}", then`))).toBe(`\`${name}\`: "<mask>", then`);
    expect(shown(redact(`**\`${name}\`** = ${SECRET}\nnext line`))).toBe(`**\`${name}\`** = <mask>\nnext line`);
    expect(redact(`**${name}**: "${SECRET}"tail`)).not.toMatch(/demoValue42|tail/);
  });

  it.each([
    '- **Token**: refreshes every hour\n- `password`: the login to send, at least 12 characters',
    '- `api_key`: required\n- **Secret**: see docs/secrets2.md',
    'count = token * 2',
  ])('keeps a description after an emphasized name: %s', text => expect(redact(text)).toBe(text));

  it('ends NAME="value" at its closing quote when ordinary words follow', () => {
    for (const quote of ['"', "'"]) {
      expect(shown(redact(`export DB_PASSWORD=${quote}fixtureletters${quote} && npm start`))).toBe(`export DB_PASSWORD=${quote}<mask>${quote} && npm start`);
      // A JSON field keeps the stricter reading of a continued shell line.
      if (!mode.endsWith('JSON')) {
        expect(shown(redact(`run -e TOKEN=${quote}two words${quote} \\\n  image`))).toBe(`run -e TOKEN=${quote}<mask>${quote} \\\n  image`);
      }
      expect(redact(`password=${quote}short${quote} ${SECRET}`)).not.toContain(SECRET);
      expect(redact(`password=${quote}short${quote}fixtureletters next`)).not.toContain('fixtureletters');
      expect(redact(`password=${quote}short${quote} token=fixtureletters`)).not.toContain('fixtureletters');
      expect(redact(`password=${quote}two words${quote} fixtureletters`)).not.toContain('fixtureletters');
      expect(redact(`password: ${quote}short${quote} fixtureletters`)).not.toContain('fixtureletters');
    }
  });

  it.each([...camelNames, ...shapedNames])('masks the credential after an authentication scheme given to %s', name => {
    for (const scheme of ['Bearer', 'Basic', 'token']) {
      for (const separator of [': ', ' = ', ': `']) expect(redact(`${name}${separator}${scheme} ${SECRET}\nnext line`)).not.toContain(SECRET);
      expect(redact(`${name}: ${scheme} needed here\nnext line`)).toBe(`${name}: ${scheme} needed here\nnext line`);
    }
  });

  it.each(camelNames)('masks a quoted plain word after a quoted or emphasized %s', name => {
    // A double-quoted label in prose inside a JSON string is not read yet,
    // for any name.
    for (const label of [...(mode.endsWith('JSON') ? [] : [`"${name}":`]), `'${name}' =`, `**${name}**:`]) {
      expect(redact(`Set ${label} "fixtureletters" here\nnext line`)).not.toContain('fixtureletters');
      expect(redact(`Set ${label} 'short' here\nnext line`)).not.toContain('short');
    }
    for (const text of [`${name}: \`fixtureletters\` here`, `- **${name}**: \`fixtureletters\` here`, `${name}: Bearer fixtureletters`,
      `${name}: \` fixtureletters \` here`, `${name}: \`fixtureletters \` here`]) {
      expect(redact(text)).not.toContain('fixtureletters');
    }
    for (const text of [`- **${name}**: \`string\`, required`, `${name}: \`config.auth.storedClientValue\``, `${name}: \`see the documentation\` first`, `${name}: Bearer \${storedClientValue}`]) {
      expect(redact(text)).toBe(text);
    }
  });

  it.each([...strictNames, ...shapedNames])('reads %s inside underscores', name => {
    for (const mark of ['_', '__']) {
      expect(redact(`${mark}${name}${mark}: ${SECRET}\nnext line`)).not.toContain(SECRET);
      expect(redact(`${mark}${name}:${mark} ${SECRET}\nnext line`)).not.toContain(SECRET);
      expect(redact(`${mark}${name}${mark}: ${SECRET}\nnext line`)).toContain('\nnext line');
    }
  });

  it.each(shapedNames)('keeps ordinary words after a quoted %s', name => {
    expect(shown(redact(`Before, ${name}: '${SECRET}' after`))).toBe(`Before, ${name}: '<mask>' after`);
    expect(redact(`${name}: '${SECRET}' ${SECRET}`)).not.toContain(SECRET);
    expect(shown(redact(`${name}: "${SECRET}"\nnext ordinary line`))).toBe(`${name}: "<mask>"\nnext ordinary line`);
  });

  it.each([...strictNames, ...shapedNames])('masks a %s property and keeps the next one', name => {
    const text = JSON.stringify({ [name]: SECRET, next: 'ordinary' });
    expect(shown(redact(text))).toBe(JSON.stringify({ [name]: '<mask>', next: 'ordinary' }));
    expect(shown(redact(`curl -d '${text}' https://example.com/`)))
      .toBe(`curl -d '${JSON.stringify({ [name]: '<mask>', next: 'ordinary' })}' https://example.com/`);
  });

  it.each(strictNames)('masks a plain word given to %s', name => {
    if (settledNames.includes(name)) expect(shown(redact(`${name}: fixtureletters`))).toBe(`${name}: <mask>`);
    expect(shown(redact(`${name}: 'fixtureletters'`))).toBe(`${name}: '<mask>'`);
    expect(shown(redact(`${name}="short"`))).toBe(`${name}="<mask>"`);
    expect(shown(redact(JSON.stringify({ [name]: 'short' })))).toBe(JSON.stringify({ [name]: '<mask>' }));
  });

  it.each(camelNames)('masks a short word with a digit as the whole value of %s', name => {
    expect(shown(redact(`${name}: hunter2\nnext line`))).toBe(`${name}: <mask>\nnext line`);
  });

  it.each([
    'export interface Tree { pages: Page[]; csrfToken: string; }\n  unfinishedToken: string | null;\n  hasPassword?: boolean;',
    "const csrfToken = listQuery.data?.csrfToken ?? '';\nconst byToken = new Map();\nlet completeCredential = false;",
    "const csrfToken = useRef<string>('');\nconst pageToken = useState<string | null>(null);",
    "const operatorToken = randomBytes(32).toString('hex');\nconst valueToken = tokens[valueIndex];",
    '$this->recaptchaSecret = $recaptchaSecret;\n$type = LoginToken::TYPE_EMAIL_UNSUBSCRIBE;',
    '<Form csrfToken={token} refreshToken={0} clientSecret={result.clientSecret} onToken={handleRefreshedToken} />',
    'const removeToken = (email: string) => {\n  getToken: () => Promise<string>;\n  if (candidate.showFileToken === requestedFileToken) {',
    'accessToken = process.env.ACCESS_TOKEN\nclientSecret: config.auth.clientSecret,\nconst sid = request.cookies.connectSid;\npwd = os.getcwd()',
    JSON.stringify({ hasPassword: true, nextToken: null, requiresSecret: false, clientSecret: { type: 'string' }, next: 'ordinary' }),
    'The privateKey: read from the vault at startup. Each accessToken: refreshed hourly.',
  ])('keeps code and its values: %s', text => expect(redact(text)).toBe(text));

  it.each(camelNames)('masks a %s that contains angle brackets', name => {
    expect(redact(`${name}: letters<${SECRET}>\nnext line`)).not.toContain(SECRET);
    expect(redact(`${name}=letters<word>${SECRET}`)).not.toContain(SECRET);
  });

  it.each([...camelNames, ...shapedNames])('masks a value alone on the line after %s', name => {
    expect(shown(redact(`**${name}:**\n\`${SECRET}\`\nnext line`))).toBe(`**${name}:**\n\`<mask>\`\nnext line`);
    expect(shown(redact(`${name}:\n\n  ${SECRET}\nnext line`))).toBe(`${name}:\n\n  <mask>\nnext line`);
    expect(redact(`${name}:\nBuild2026Linux is ready`)).toBe(`${name}:\nBuild2026Linux is ready`);
  });

  it('keeps a later credential line masked after NAME="value" in JSON', () => {
    const text = JSON.stringify({ body: `password="two words" and then\n${SECRET}` });
    expect(redact(text)).not.toContain(SECRET);
  });

  it.each(['--passphrase', '--client-secret', '--accessToken', '--pwd', '--sid'])('masks the argument of %s', flag => {
    expect(shown(redact(`tool ${flag} ${SECRET} run`))).toBe(`tool ${flag} <mask> run`);
    expect(shown(redact(`tool ${flag}=${SECRET} run`))).toBe(`tool ${flag}=<mask> run`);
  });

  it.each([
    'PWD=/home/alice/project\nOLDPWD=/home/alice/Project2',
    'pwd: /srv/App2/current',
    'pwd: C:\\Work\\Project2\\src',
    JSON.stringify({ pwd: '/home/alice/Project2', next: 'ordinary' }),
    JSON.stringify({ pwd: { type: 'string' }, sid: null, next: 'ordinary' }),
    'sid: pending',
    'PHPSESSID=deleted; connect.sid: none',
    'API key: not set\nAccess key: press Ctrl+K\nPrivate key: keep it on the server',
    'API key: ask for one, stored under prod-eu-west-1 in the vault',
    'The API key is in the vault. An access key opens the menu.',
    'session_id: 6b806d8e-5a96-4395-bb8a-97c8f2abff15',
    'sessionId=6b806d8e-5a96-4395-bb8a-97c8f2abff15',
    'tokenCount: 512, maxTokens: 4096, passwordField: visible, secretName: backup',
    'queryKey: todos2026List\nprimaryKey: customerId9\ncacheKey=Build42Linux\npublicKey: Fixture12345',
    'const accessTokenPath = "/v1/Token2";',
  ])('keeps ordinary text: %s', text => expect(redact(text)).toBe(text));

  it.each(shapedNames.filter(name => !/pwd/i.test(name)))('ends a bare %s at its first word', name => {
    for (const rest of ['; Path=/; HttpOnly', ', then more words', ') and more', ' https://example.com/']) {
      expect(shown(redact(`Before (${name}: ${SECRET}${rest}\nnext line`))).toBe(`Before (${name}: <mask>${rest}\nnext line`);
      expect(shown(redact(`'${name}=${SECRET}'${rest}`))).toBe(`'${name}=<mask>'${rest}`);
    }
    expect(redact(`${name}: ab,${SECRET};${SECRET} next`)).not.toContain(SECRET);
    expect(shown(redact(`**${name}:** ${SECRET}, next`))).toBe(`**${name}:** <mask>, next`);
    expect(shown(redact(`**${name}**: ${SECRET}, next`))).toBe(`**${name}**: <mask>, next`);
  });

  it.each(['pwd', 'PWD'])('covers a %s containing spaces', name => {
    expect(shown(redact(`${name}: ${SECRET} and, more\nnext line`))).toBe(`${name}: <mask>\nnext line`);
  });

  it.each(camelNames)('reads %s as a query parameter', name => {
    for (const value of [SECRET, 'fixtureletters', 'x1']) {
      expect(shown(redact(`https://app.example/?a=1&${name}=${value}&view=all done`))).toBe(`https://app.example/?a=1&${name}=<mask>&view=all done`);
      expect(shown(redact(`'https://app.example/?${name}=${value}' then`))).toBe(`'https://app.example/?${name}=<mask>' then`);
    }
    for (const value of [SECRET, 'fixtureletters']) {
      for (const quote of ['"', "'", '\\"', ...(value === SECRET ? ['`'] : [])]) {
        expect(redact(`https://app.example/?a=1&${name}=${quote}${value}${quote} then`)).not.toContain(value);
        expect(redact(`build &&${name}=${quote}${value}${quote}\nnext line`)).not.toContain(value);
      }
    }
    for (const text of [
      `$url = 'https://app.example/?${name}=' . $value;\n$next = run('ordinary');\nlast line`,
      `url = "https://app.example/?${name}=" + value\nnext = run("ordinary")`,
      `\`https://app.example/?${name}=\${value}&view=all\``,
      `https://app.example/?${name}={value}&view=all`,
      `https://app.example/?${name}=<value>&view=all`,
    ]) expect(redact(text)).toBe(text);
  });

  it.each([...camelNames, 'sid', 'pwd'])('reads %s as a parameter only before a plain =', name => {
    for (const separator of [' = ', ': ']) {
      expect(redact(`build &${name}${separator}"first ${SECRET}"\nnext line`)).not.toContain(SECRET);
      expect(redact(`build &${name}${separator}Basic ${SECRET}\nnext line`)).not.toContain(SECRET);
    }
  });

  it('ends a query parameter at the next one', () => {
    expect(shown(redact('https://app.example/?pwd=x&view=all done'))).toBe('https://app.example/?pwd=<mask>&view=all done');
    expect(shown(redact(`https://app.example/?a=1&sid=${SECRET}&view=all#top`))).toBe('https://app.example/?a=1&sid=<mask>&view=all#top');
    expect(shown(redact(`<https://app.example/?sid=${SECRET}> then`))).toBe('<https://app.example/?sid=<mask>> then');
    expect(redact('https://app.example/?sid=news&view=all')).toBe('https://app.example/?sid=news&view=all');
  });

  it.each(['password.pwd', 'secret.sid', 'db.token.pwd', 'client_secret.pwd', 'auth_token.connect.sid'])('masks any value given to %s', name => {
    for (const text of [`${name}: plain`, `${name}=plain`, `{"${name}":"plain"}`, `${name}: |\n  plain\nnext: ordinary`]) {
      expect(redact(text)).not.toContain('plain');
    }
  });

  it.each([...strictNames, ...shapedNames])('reads a YAML block under %s', name => {
    const safe = redact(`${name}: |\n  ${SECRET}\nnext: ordinary`);
    expect(safe).not.toContain(SECRET);
    expect(safe).toContain('\nnext: ordinary');
  });

  it.each(shapedNames)('keeps an ordinary YAML block under %s', name => {
    const text = `${name}: |\n  see the handbook\nnext: ordinary`;
    expect(redact(text)).toBe(text);
  });

  it.each(camelNames)('masks all of a quoted value after an emphasized %s', name => {
    const long = 'word '.repeat(60);
    for (const value of ['"first\\"tailword"', '"first"tailword', `"first ${long}tailword"`, "'first don't tailword'", `'first ${long}don't ${long}tailword'`]) {
      const safe = redact(`**${name}**: ${value} next\nnext line`);
      expect(safe).not.toMatch(/first|tailword/);
      expect(safe).toContain(' next\nnext line');
    }
  });

  it.each(camelNames)('masks the rest of the line when only contractions follow an emphasized %s', name => {
    for (const value of ["'first don't tailword", "'don't tailword", "'first'tailword", `'first ${'word '.repeat(60)}don't tailword`]) {
      const safe = redact(`**${name}**: ${value}\nnext line`);
      expect(safe).not.toMatch(/first|tailword/);
      expect(safe).toContain('\nnext line');
    }
  });

  it.each(shapedNames)('still checks the whole word when a quote ends inside it: %s', name => {
    expect(redact(`**${name}**: '${SECRET}'s and 'other'`)).not.toContain(SECRET);
    expect(redact(`**${name}**: "ab"${SECRET} next`)).not.toContain(SECRET);
    expect(redact(`**${name}**: "${SECRET} ${'word '.repeat(60)}"`)).not.toContain(SECRET);
  });

  it.each(shapedNames.filter(name => !name.includes(' ')))('checks the query parameter %s up to a backslash', name => {
    for (const value of [`${SECRET}\\tail`, `${SECRET}\\tail99\\more`]) {
      const url = `https://h.example/?${name}=${value}&view=all`;
      for (const text of [url, JSON.stringify({ url }), JSON.stringify(JSON.stringify({ url }))]) {
        expect(redact(text)).not.toContain(SECRET);
        expect(redact(text)).toContain('&view=all');
      }
    }
  });

  it.each(['sid', 'connect.sid'])('keeps an ordinary query parameter %s', name => {
    for (const value of ['main\\side', 'C:\\builds\\demoBuild42', 'docs\\demoBuild42\\x']) {
      const text = `https://h.example/?${name}=${value}&view=all`;
      expect(redact(text)).toBe(text);
    }
  });

  it.each(camelNames)('keeps a backslash inside the query parameter %s', name => {
    const url = `https://h.example/?${name}=${SECRET}\\tailword&view=all`;
    for (const text of [url, JSON.stringify({ url }), JSON.stringify(JSON.stringify({ url }))]) {
      const safe = redact(text);
      expect(safe).not.toMatch(/demoValue42|tailword/);
      expect(safe).toContain('&view=all');
    }
    expect(redact(`https://h.example/?${name}=${SECRET}\nnext line`)).toContain('\nnext line');
  });
});
