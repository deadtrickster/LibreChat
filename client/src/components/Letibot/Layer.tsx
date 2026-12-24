import { useEffect } from 'react';
import { useSetAtom } from 'jotai';
import { useLetibotOpenCardsQuery } from '~/data-provider/Letibot/cards';
import useLetibotCardEvents from '~/hooks/Letibot/useLetibotCardEvents';
import LetibotCardIsland from './CardIsland';
import useCardLinks from './useCardLinks';
import { letibotOpenCardsAtom } from './state';

/**
 * App-level letibot card presence: the one open-card query, the live event stream, and the
 * island over the chat. The summary is published to the atom the sidebar rows and the tab badge
 * read, so a row's badge needs no query of its own.
 */
export default function LetibotCardsLayer() {
  const { data } = useLetibotOpenCardsQuery();
  const setOpenCards = useSetAtom(letibotOpenCardsAtom);
  useLetibotCardEvents(true);
  useCardLinks();

  useEffect(() => {
    if (data) {
      setOpenCards(data);
    }
  }, [data, setOpenCards]);

  return <LetibotCardIsland />;
}
