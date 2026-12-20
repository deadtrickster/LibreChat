import { useAtom } from 'jotai';
import { Dropdown } from '@librechat/client';
import { CHATS_PAGE_SIZES, chatsPageSizeAtom } from '~/components/Conversations/chatFilters';
import { useLocalize } from '~/hooks';

/** How many chats one page of the sidebar list holds before its More button. */
export default function ChatsPageSize() {
  const localize = useLocalize();
  const [pageSize, setPageSize] = useAtom(chatsPageSizeAtom);

  const handleChange = (value: string) => {
    const next = Number(value);
    if (!(CHATS_PAGE_SIZES as readonly number[]).includes(next)) {
      return;
    }
    setPageSize(next);
  };

  const options = CHATS_PAGE_SIZES.map((candidate) => ({
    value: String(candidate),
    label: localize('com_nav_chats_per_page_option', { count: candidate }),
  }));

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <div id="chats-per-page-label" className="text-text-primary text-sm">
          {localize('com_nav_chats_per_page')}
        </div>
        <p id="chats-per-page-description" className="text-text-secondary mt-1 text-xs">
          {localize('com_nav_chats_per_page_description')}
        </p>
      </div>
      <Dropdown
        value={String(pageSize)}
        options={options}
        onChange={handleChange}
        testId="chats-per-page"
        aria-labelledby="chats-per-page-label"
        aria-describedby="chats-per-page-description"
        className="shrink-0"
        minWidth="14rem"
        triggerClassName="w-full sm:w-[12rem]"
      />
    </div>
  );
}
