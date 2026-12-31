export const attachedRedirectCases = ['--data', '-d', '-H', '--header', '--output'].flatMap(option =>
  ['>', '>>', '<', '>|', '&>'].flatMap(redirect =>
    ['-u ', '--user ', '-U', '--proxy-user='].flatMap(login =>
      ['', 'sudo ', '/usr/bin/'].map(prefix => ({
        text: `${prefix}curl ${option}${redirect}/dev/null -- ${login}alice:fixtureletters https://example.com/`,
        secret: 'fixtureletters',
      })))));

export const prefixedFormattingCases = ['password:', 'DB_PASSWORD=', 'api_key:'].flatMap(label =>
  ['> ', '>> ', '| ', '1. ', '- ', '- [x] ', '• ', '(1) ', 'a) '].flatMap(prefix =>
    ['# note', '// note', '-- note', '<!-- note -->', '<!-- note --!>', '```text', '~~~text', 'Value:']
      .map(row => ({
        text: `${label}\n${prefix}${row}${prefix === '| ' ? ' |' : ''}\nfixtureletters\nThe following line stays visible.`,
        secret: 'fixtureletters',
      }))));

export const strictAmbiguousCases = ['auth', 'session', 'cookie'].flatMap(key =>
  [':', '='].flatMap(separator => ['\n', ' \n', '\r\n'].flatMap(gap =>
    ['fixtureletters', 'swordfish', 'hunter2'].map(secret => ({
      text: `${key}${separator}${gap}${secret}\nThe following line stays visible.`, secret,
    })))));

export const shellContinuationCases = ['PASSWORD', 'password', 'api_key'].flatMap(key =>
  [':', '='].flatMap(separator => ['', 'export '].flatMap(prefix =>
    ['\n', '\r\n'].flatMap(newline => [1, 3].flatMap(slashes => [1, 3].map(lines => ({
      text: `${prefix}${key}${separator}first${'\\'.repeat(slashes)}${newline}`
        + `middle${'\\'.repeat(slashes)}${newline}`.repeat(lines - 1)
        + 'suffixletters\nThe following line stays visible.',
      secret: 'suffixletters',
    })))))));
