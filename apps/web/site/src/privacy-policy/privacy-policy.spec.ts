import { expect, it } from 'vitest';

import english from './en.md?raw';
import spanish from './es.md?raw';

const policies = { en: english, es: spanish };

const sections = [
  ['The main points', 'Lo más importante'],
  ['Who is responsible for your data', 'Quién es responsable de tus datos'],
  ['Your account data', 'Datos de tu cuenta'],
  ['Sign in with Google', 'Inicio de sesión con Google'],
  ['Cloud Example', 'Cloud Example'],
  ['Vault Example', 'Vault Example'],
  ['Cookies and data in your browser', 'Cookies y datos en tu navegador'],
  ['Visits, usage and errors', 'Visitas, uso y errores'],
  ['Who we share data with', 'Con quién compartimos datos'],
  ['How long we keep data', 'Cuánto tiempo guardamos los datos'],
  ['Your rights', 'Tus derechos'],
  ['Security', 'Seguridad'],
  ['Changes to this policy', 'Cambios a esta política'],
];

function headings(markdown: string) {
  return Array.from(markdown.matchAll(/^## (.+)$/gm), ([, heading]) => heading);
}

it('lists the same policy sections in the same order in both languages', () => {
  expect(headings(policies.en)).toEqual(sections.map(([en]) => en));
  expect(headings(policies.es)).toEqual(sections.map(([, es]) => es));
});

it.each([
  { locale: 'en', effective: 'Effective January 1, 2027.' },
  { locale: 'es', effective: 'Vigente desde el 1 de enero de 2027.' },
] as const)('includes the contact and effective date without draft markers in $locale', ({ locale, effective }) => {
  expect(policies[locale]).toContain(effective);
  expect(policies[locale]).toContain('[hi@visomi.dev](mailto:hi@visomi.dev)');
  expect(policies[locale]).not.toContain('visomi.dev@gmail.com');
  expect(policies[locale]).not.toMatch(/\b(?:UNCONFIRMED|SIN CONFIRMAR|TODO)\b/);
});

it.each([
  {
    locale: 'en',
    topics: [
      'What we receive',
      'How we use it',
      'What we keep',
      'Who it is shared with',
      'How it is protected',
      'How long we keep it',
      'How to ask for deletion',
    ],
  },
  {
    locale: 'es',
    topics: [
      'Qué recibimos',
      'Para qué lo usamos',
      'Qué guardamos',
      'Con quién se comparte',
      'Cómo se protegen',
      'Cuánto se guardan',
      'Cómo pedir que se borren',
    ],
  },
] as const)('covers all Google data handling topics in $locale', ({ locale, topics }) => {
  const [, google] = policies[locale].split(
    locale === 'en' ? '## Sign in with Google\n' : '## Inicio de sesión con Google\n',
  );
  const [section] = google.split(/^## /m);

  expect(Array.from(section.matchAll(/^- \*\*(.+?)\.\*\* \S/gm), ([, topic]) => topic)).toEqual(topics);
});
