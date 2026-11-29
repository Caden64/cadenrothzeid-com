import type { APIRoute } from 'astro';
import { plainText } from '../../lib/public-output';
import { absoluteUrl, getSiteContent } from '../../lib/site';

export const GET: APIRoute = async ({ site }) => {
  const { profile } = await getSiteContent();
  if (!profile.email) return new Response(null, { status: 404 });
  const email = encodeURIComponent(profile.email).replace('%40', '@');
  return plainText(
    [
      `Contact: mailto:${email}`,
      'Expires: 2027-11-28T00:00:00Z',
      'Preferred-Languages: en',
      `Canonical: ${absoluteUrl('/.well-known/security.txt', site!)}`,
      '',
    ].join('\n'),
  );
};
