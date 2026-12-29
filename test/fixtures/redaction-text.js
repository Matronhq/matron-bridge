// Synthetic inputs shared by the chat publication and room delivery tests.
export const STRUCTURED_SECRET = 'FixtureSecret99';
export const structuredRedactionCases = [
  ...['password', 'token', 'auth', 'session', 'api_key', 'token:'].map((key) => ({
    label: `nested ${key} field`,
    text: JSON.stringify({ body: JSON.stringify({ [key]: STRUCTURED_SECRET, next: 'inner ordinary' }), next: 'outer ordinary' }),
  })),
  {
    label: 'leading CLI flag in a JSON string',
    text: JSON.stringify({ body: `--session=${STRUCTURED_SECRET}\n--out=report.json`, next: 'outer ordinary' }),
  },
  {
    label: 'YAML block inside a JSON string',
    text: JSON.stringify({ body: `auth: |\n  ${STRUCTURED_SECRET}\nnext: ordinary`, next: 'outer ordinary' }),
  },
];

export const embeddedJsonCases = ['password', 'token', 'auth', 'session', 'api_key'].map(key => ({
  label: `curl body with nested ${key}`,
  text: `curl -d '${JSON.stringify({ body: JSON.stringify({ [key]: STRUCTURED_SECRET, next: 'inner ordinary' }), next: 'outer ordinary' })}' https://example.com/`,
}));

export const publicationRedactionCases = [...structuredRedactionCases, ...embeddedJsonCases];
