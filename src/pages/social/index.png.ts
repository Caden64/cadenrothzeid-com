import type { APIRoute } from 'astro';
import { getSiteContent } from '../../lib/site';
import { renderSocialImage } from '../../lib/social-image';

export const GET: APIRoute = async ({ site }) => {
  const { profile } = await getSiteContent();
  return renderSocialImage({
    title: profile.name,
    label: 'Developer portfolio',
    hostname: site!.hostname,
  });
};
