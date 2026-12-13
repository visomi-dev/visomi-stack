import type { SiteLocale } from '../content/site';

export const blogCopy = {
  en: {
    title: 'Blog',
    description: 'Updates and engineering notes about Visomi Stack.',
    empty: 'No posts have been published yet.',
    unavailable: 'The blog is temporarily unavailable.',
    notFound: 'This blog page could not be found.',
    back: 'Back to the blog',
    pagination: 'Blog pages',
    page: 'Page',
    previous: 'Previous page',
    next: 'Next page',
    translation: 'Read in Spanish',
  },
  es: {
    title: 'Blog',
    description: 'Novedades y notas de ingeniería sobre Visomi Stack.',
    empty: 'Todavía no hay artículos publicados.',
    unavailable: 'El blog no está disponible en este momento.',
    notFound: 'No se encontró esta página del blog.',
    back: 'Volver al blog',
    pagination: 'Páginas del blog',
    page: 'Página',
    previous: 'Página anterior',
    next: 'Página siguiente',
    translation: 'Leer en inglés',
  },
} as const;

export function blogLanguage(locale: SiteLocale) {
  return locale === 'es' ? 'es-MX' : 'en';
}
