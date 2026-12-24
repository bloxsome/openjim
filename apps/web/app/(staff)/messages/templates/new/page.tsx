'use client';

import { useRouter } from 'next/navigation';
import { sharedFields, templateRef } from '@/components/messages';
import { TemplateEditor } from '@/components/template-editor';
import { api, type MessageTemplate } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ErrorNote, Loading } from '../../../../ui';

export default function NewTemplatePage() {
  const router = useRouter();
  const { orgId, can } = useStaff();
  const templates = useLoad<MessageTemplate[]>(() => api.GET('/v1/orgs/{orgId}/message-templates', { params: { path: { orgId } } }), [orgId]);

  if (!can('message.manage')) return <ErrorNote>Your role does not let you create templates.</ErrorNote>;
  if (templates.error) return <ErrorNote>{templates.error}</ErrorNote>;
  if (!templates.data) return <Loading />;
  return <TemplateEditor fields={sharedFields(templates.data)} onSaved={(created) => router.replace(`/messages/templates/${templateRef(created)}`)} />;
}
