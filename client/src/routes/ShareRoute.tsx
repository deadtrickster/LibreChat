import { AuthContextProvider } from '~/hooks/AuthContext';
import { ToolLabelTitlesProvider } from '~/Providers/ToolLabelTitlesContext';
import ShareView from '~/components/Share/ShareView';
import '~/components/Chat/Messages/hosts';

export default function ShareRoute() {
  return (
    <AuthContextProvider authConfig={{ loginRedirect: '/login', optional: true }}>
      <ToolLabelTitlesProvider>
        <ShareView />
      </ToolLabelTitlesProvider>
    </AuthContextProvider>
  );
}
