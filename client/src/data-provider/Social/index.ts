import { useSocialEnabledQuery } from 'librechat-data-provider/react-query';

/** False while loading and on any failure (the routes answer 404 when the feature is off). */
export const useSocialEnabled = (): boolean =>
  useSocialEnabledQuery({ retry: false }).data?.enabled === true;
