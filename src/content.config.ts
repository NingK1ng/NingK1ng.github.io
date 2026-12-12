import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

// Each entry is a folder named by its writing day: 2026-11-28, then 2026-11-28-2 for a second piece that day.
const byFolder = ({ entry }: { entry: string }) => entry.split('/')[0];
const day = z.union([z.string(), z.date()]).transform((value) => (typeof value === 'string' ? value : value.toISOString().slice(0, 10)));

const videos = z.array(z.object({
  provider: z.literal('github-pages'),
  project: z.string().regex(/^blog-videos-[0-9]{2,3}$/),
  id: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
})).optional();

const science = defineCollection({
  loader: glob({ pattern: '*/index.md', base: './content/science', generateId: byFolder }),
  schema: z.object({
    id: z.string().optional(),
    date: day.optional(),
    title: z.string().optional(),
    continued: z.array(day).optional(),
    writer: z.number().optional(),
    videos,
  }),
});

// Pieces from 白 and the web writer. A sealed piece carries only its title, dates and reason.
const fiction = defineCollection({
  loader: glob({ pattern: '*/index.md', base: './content/fiction', generateId: byFolder }),
  schema: z.object({
    id: z.string().optional(),
    title: z.string().optional(),
    date: day,
    source: z.literal('web').optional(),
    continued: z.array(day).optional(),
    modified: z.number().optional(),
    writer: z.number().optional(),
    videos,
    sealed: z.string().optional(),
    prompt: z.string().optional(),
  }),
});

export const collections = { science, fiction };
