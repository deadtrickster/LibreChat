import { useInfiniteQuery } from '@tanstack/react-query';
import { apiBaseUrl, request } from 'librechat-data-provider';

export type GalleryArtifact = {
  id: string;
  conversationId: string;
  conversationTitle: string;
  messageId: string;
  identifier: string;
  type: string;
  title: string;
  createdAt: string;
  content: string;
  truncated: boolean;
};

export type GalleryPage = { items: GalleryArtifact[]; nextCursor: string | null };

export const ARTIFACTS_GALLERY_KEY = 'artifactsGallery';

export const useArtifactsGalleryQuery = (enabled = true) =>
  useInfiniteQuery<GalleryPage>(
    [ARTIFACTS_GALLERY_KEY],
    ({ pageParam }) =>
      request.get(
        `${apiBaseUrl()}/api/artifacts/gallery${
          pageParam ? `?before=${encodeURIComponent(String(pageParam))}` : ''
        }`,
      ),
    {
      enabled,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  );
