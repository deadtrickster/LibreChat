import { useId, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Trash, UserPlus, Users } from 'lucide-react';
import { Button, Input, Label, Spinner } from '@librechat/client';
import type { FormEvent } from 'react';
import type { TSocialContact, TSocialGroup, TSocialRelation } from 'librechat-data-provider';
import {
  useContactsQuery,
  useSocialGroupsQuery,
  useSocialEnabledQuery,
  useContactRequestsQuery,
  useRemoveContactMutation,
  useRequestContactMutation,
  useCreateSocialGroupMutation,
  useDeleteSocialGroupMutation,
  useAddSocialGroupMemberMutation,
  useRespondContactRequestMutation,
  useRemoveSocialGroupMemberMutation,
} from 'librechat-data-provider/react-query';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import { RELATIONS, partyName, relationKey } from './utils';
import MemberAvatar from './MemberAvatar';
import { RoleCapability } from 'librechat-data-provider';
import { useAssistantMeQuery } from '~/data-provider/Assistant';
import { useLocalize, useRoleCan } from '~/hooks';

const selectClass =
  'h-theme-button border-border-light bg-surface-primary text-text-primary rounded-lg border px-2 text-sm';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h2 id={id} className="text-text-secondary text-sm font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="text-text-secondary text-sm">{text}</p>;
}

function ErrorText({ show, text }: { show: boolean; text: string }) {
  if (!show) {
    return null;
  }
  return (
    <p role="alert" className="text-text-destructive text-sm">
      {text}
    </p>
  );
}

function Requests() {
  const localize = useLocalize();
  const { data } = useContactRequestsQuery();
  const respond = useRespondContactRequestMutation();
  const kids = useAssistantMeQuery().data?.family?.kids ?? [];
  const kidName = (id?: string) => kids.find((k) => k.userId === id)?.name ?? '';
  const incoming = data?.incoming ?? [];
  const outgoing = data?.outgoing ?? [];

  return (
    <Section title={localize('com_social_requests')}>
      {incoming.length === 0 && outgoing.length === 0 && (
        <Empty text={localize('com_social_no_requests')} />
      )}
      <ul className="flex flex-col gap-1">
        {incoming.map((req) => {
          const name = partyName(req.from);
          return (
            <li key={req.requestId} className="flex flex-wrap items-center gap-2 py-1">
              <MemberAvatar name={name} />
              <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
              {req.forKid ? (
                <span className="text-text-secondary text-xs" data-testid="contact-request-for-kid">
                  {localize('com_social_for_kid', { name: kidName(req.forKid) })}
                </span>
              ) : null}
              <span className="text-text-secondary text-xs">
                {localize(relationKey(req.relation))}
              </span>
              <Button
                size="compact"
                aria-label={localize('com_social_accept', { name })}
                disabled={respond.isLoading}
                onClick={() =>
                  respond.mutate({ requestId: req.requestId, accept: true, forKid: req.forKid })
                }
              >
                {localize('com_social_accept_short')}
              </Button>
              <Button
                size="compact"
                variant="outline"
                aria-label={localize('com_social_decline', { name })}
                disabled={respond.isLoading}
                onClick={() =>
                  respond.mutate({ requestId: req.requestId, accept: false, forKid: req.forKid })
                }
              >
                {localize('com_social_decline_short')}
              </Button>
            </li>
          );
        })}
        {outgoing.map((req) => {
          const name = partyName(req.to);
          return (
            <li key={req.requestId} className="flex flex-wrap items-center gap-2 py-1">
              <MemberAvatar name={name} />
              <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
              <span className="text-text-secondary text-xs">{localize('com_social_pending')}</span>
            </li>
          );
        })}
      </ul>
      <ErrorText show={respond.isError} text={localize('com_social_error')} />
    </Section>
  );
}

function AddContact() {
  const localize = useLocalize();
  const toId = useId();
  const relationId = useId();
  const [to, setTo] = useState('');
  const [relation, setRelation] = useState<TSocialRelation>('friend');
  const request = useRequestContactMutation();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const target = to.trim();
    if (!target) {
      return;
    }
    request.mutate({ to: target, relation }, { onSuccess: () => setTo('') });
  };

  return (
    <Section title={localize('com_social_add_contact')}>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-[12rem] flex-1 flex-col gap-1">
          <Label htmlFor={toId}>{localize('com_social_add_contact_to')}</Label>
          <Input id={toId} value={to} autoComplete="off" onChange={(e) => setTo(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={relationId}>{localize('com_social_relation')}</Label>
          <select
            id={relationId}
            className={selectClass}
            value={relation}
            onChange={(e) => setRelation(e.target.value as TSocialRelation)}
          >
            {RELATIONS.map((r) => (
              <option key={r} value={r}>
                {localize(relationKey(r))}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" disabled={request.isLoading || !to.trim()}>
          <UserPlus className="icon-sm me-1" aria-hidden="true" />
          {localize('com_social_send_request')}
        </Button>
      </form>
      {request.isSuccess && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_social_request_sent')}
        </p>
      )}
      <ErrorText show={request.isError} text={localize('com_social_request_error')} />
    </Section>
  );
}

function ContactList({ contacts }: { contacts: TSocialContact[] }) {
  const localize = useLocalize();
  const remove = useRemoveContactMutation();
  return (
    <Section title={localize('com_social_contacts')}>
      {contacts.length === 0 && <Empty text={localize('com_social_no_contacts')} />}
      <ul className="flex flex-col gap-1">
        {contacts.map((c) => {
          const name = partyName(c);
          return (
            <li key={c.userId} className="flex items-center gap-2 py-1">
              <MemberAvatar name={name} />
              <span className="min-w-0 flex-1 truncate text-sm">
                {name}
                {c.username && c.username !== name && (
                  <span className="text-text-secondary ms-1">@{c.username}</span>
                )}
              </span>
              <span className="text-text-secondary text-xs">
                {localize(relationKey(c.relation))}
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={localize('com_social_remove_contact', { name })}
                disabled={remove.isLoading}
                onClick={() => remove.mutate(c.userId)}
              >
                <Trash className="icon-sm" aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ul>
      <ErrorText show={remove.isError} text={localize('com_social_error')} />
    </Section>
  );
}

function GroupCard({ group, contacts }: { group: TSocialGroup; contacts: TSocialContact[] }) {
  const localize = useLocalize();
  const selectId = useId();
  const [pick, setPick] = useState('');
  const add = useAddSocialGroupMemberMutation();
  const remove = useRemoveSocialGroupMemberMutation();
  const del = useDeleteSocialGroupMutation();
  const names = useMemo(() => new Map(contacts.map((c) => [c.userId, partyName(c)])), [contacts]);
  const candidates = contacts.filter((c) => !group.members.includes(c.userId));

  return (
    <li className="border-border-light flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <Users className="icon-sm text-text-secondary" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{group.name}</span>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={localize('com_social_delete_group', { name: group.name })}
          disabled={del.isLoading}
          onClick={() => del.mutate(group.groupId)}
        >
          <Trash className="icon-sm" aria-hidden="true" />
        </Button>
      </div>
      <ul className="flex flex-wrap gap-1" aria-label={localize('com_social_members')}>
        {group.members.map((userId) => {
          const name = names.get(userId) ?? userId;
          return (
            <li
              key={userId}
              className="bg-surface-secondary flex items-center gap-1 rounded-full py-0.5 ps-2 pe-1 text-xs"
            >
              {name}
              <button
                type="button"
                className="hover:bg-surface-hover rounded-full px-1"
                aria-label={localize('com_social_remove_from_group', { name, group: group.name })}
                onClick={() => remove.mutate({ groupId: group.groupId, userId })}
              >
                ×
              </button>
            </li>
          );
        })}
      </ul>
      {candidates.length > 0 && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (pick) {
              add.mutate(
                { groupId: group.groupId, userId: pick },
                { onSuccess: () => setPick('') },
              );
            }
          }}
        >
          <label htmlFor={selectId} className="sr-only">
            {localize('com_social_add_to_group', { group: group.name })}
          </label>
          <select
            id={selectId}
            className={`${selectClass} min-w-0 flex-1`}
            value={pick}
            onChange={(e) => setPick(e.target.value)}
          >
            <option value="">{localize('com_social_pick_contact')}</option>
            {candidates.map((c) => (
              <option key={c.userId} value={c.userId}>
                {partyName(c)}
              </option>
            ))}
          </select>
          <Button size="compact" type="submit" variant="outline" disabled={!pick || add.isLoading}>
            {localize('com_ui_add')}
          </Button>
        </form>
      )}
      <ErrorText
        show={add.isError || remove.isError || del.isError}
        text={localize('com_social_error')}
      />
    </li>
  );
}

function Groups({ contacts }: { contacts: TSocialContact[] }) {
  const localize = useLocalize();
  const nameId = useId();
  const [name, setName] = useState('');
  const { data: groups = [] } = useSocialGroupsQuery();
  const create = useCreateSocialGroupMutation();

  return (
    <Section title={localize('com_social_groups')}>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = name.trim();
          if (trimmed) {
            create.mutate(trimmed, { onSuccess: () => setName('') });
          }
        }}
      >
        <div className="flex min-w-[12rem] flex-1 flex-col gap-1">
          <Label htmlFor={nameId}>{localize('com_social_group_name')}</Label>
          <Input id={nameId} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button type="submit" disabled={create.isLoading || !name.trim()}>
          {localize('com_social_create_group')}
        </Button>
      </form>
      <ErrorText show={create.isError} text={localize('com_social_error')} />
      {groups.length === 0 && <Empty text={localize('com_social_no_groups')} />}
      <ul className="flex flex-col gap-2">
        {groups.map((g) => (
          <GroupCard key={g.groupId} group={g} contacts={contacts} />
        ))}
      </ul>
    </Section>
  );
}

function ContactsContent() {
  const { data: contacts = [], isLoading } = useContactsQuery();
  /* A child neither sends nor answers requests: its guardian sees the ones that reach it. */
  const contactsOffered = useRoleCan(RoleCapability.contacts);
  if (isLoading) {
    return <Spinner className="m-auto" />;
  }
  return (
    <>
      {contactsOffered && <Requests />}
      {contactsOffered && <AddContact />}
      <ContactList contacts={contacts} />
      <Groups contacts={contacts} />
    </>
  );
}

export default function ContactsView() {
  const localize = useLocalize();
  const isSmallScreen = useDrawerViewport();
  const { data, isLoading } = useSocialEnabledQuery({ retry: false });

  if (isLoading) {
    return (
      <div className="bg-surface-primary-alt flex h-full w-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (data?.enabled !== true) {
    return <Navigate to="/c/new" replace />;
  }

  return (
    <div className="bg-surface-primary-alt text-text-primary flex h-full w-full min-w-0 flex-col">
      <header className="flex min-h-14 shrink-0 items-center gap-3 px-4 py-3 sm:px-6">
        {isSmallScreen && <OpenSidebar />}
        <h1 className="text-base font-semibold">{localize('com_social_contacts')}</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 pb-8 sm:px-6">
          <ContactsContent />
        </div>
      </div>
    </div>
  );
}
