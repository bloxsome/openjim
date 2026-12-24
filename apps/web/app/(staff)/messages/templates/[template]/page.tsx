'use client';

import { useParams, useRouter } from 'next/navigation';
import { templateRef } from '@/components/messages';
import { TemplateEditor } from '@/components/template-editor';
import { api, type MessageTemplate } from '@/lib/api';
import { useLoad } from '@/lib/hooks';
import { useStaff } from '@/lib/session';
import { ErrorNote, LinkButton, Loading } from '../../../../ui';

export default function TemplatePage() {
  const router = useRouter();
  const ref = decodeURIComponent(useParams<{ template: string }>().template);
  const { orgId } = useStaff();
  // The API has no single-template read, so it comes from the list.
  const templates = useLoad<MessageTemplate[]>(() => api.GET('/v1/orgs/{orgId}/message-templates', { params: { path: { orgId } } }), [orgId]);

  if (templates.error) return <ErrorNote>{templates.error}</ErrorNote>;
  if (!templates.data) return <Loading />;
  const template = templates.data.find((t) => templateRef(t) === ref);
  if (!template) {
    return (
      <div className="space-y-4">
        <ErrorNote>This template does not exist. It may have been deleted.</ErrorNote>
        <LinkButton href="/messages/templates">Back to templates</LinkButton>
      </div>
    );
  }
  return (
    <TemplateEditor
      key={ref}
      template={template}
      fields={template.fields}
      onSaved={(saved) => templates.set(templates.data!.map((t) => (templateRef(t) === ref ? saved : t)))}
      onDeleted={() => router.replace('/messages/templates')}
    />
  );
}
