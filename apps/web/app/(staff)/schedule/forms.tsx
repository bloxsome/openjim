'use client';

import { useState } from 'react';
import { api, failure, type Body, type ClassSeries, type Location } from '@/lib/api';
import { ClassTypeSelect } from '@/components/class-types';
import { chosenCoaches, CoachFields } from '@/components/coaches';
import { LocationSelect, ProgramSelect } from '@/components/schedule';
import { dayKey, text, timeKey, todayIn, WEEKDAYS, wholeNumber, zonedToInstant } from '@/lib/format';
import { useStaff } from '@/lib/session';
import { Checkbox, Field, Form, Textarea } from '../../ui';

export function SeriesEditForm({ series, onCancel, onDone }: { series: ClassSeries; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const [active, setActive] = useState(series.active);
  const [endsOn, setEndsOn] = useState(series.endsOn ?? '');
  const pausing = series.active && !active;
  const shortening = endsOn !== '' && (series.endsOn === null || endsOn < series.endsOn);
  return (
    <Form
      submit="Save changes"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const capacity = wholeNumber(form, 'capacity');
        if (capacity === null || Number.isNaN(capacity) || capacity < 1) return 'Capacity must be a whole number of at least 1.';
        if (endsOn && endsOn < series.startsOn) return 'The end date cannot be before the start date.';
        if ((pausing || shortening) && form.get('confirmCancel') !== 'on') return 'Tick the box to confirm that upcoming sessions will be canceled.';
        const type = form.has('classTypeId') ? { classTypeId: text(form, 'classTypeId') ?? null } : {};
        const program = form.has('programId') ? { programId: text(form, 'programId') ?? null } : {};
        const result = await api.PATCH('/v1/orgs/{orgId}/class-series/{seriesId}', {
          params: { path: { orgId, seriesId: series.id } },
          body: { name: text(form, 'name') ?? '', capacity, endsOn: endsOn || null, active, ...chosenCoaches(form), ...type, ...program },
        });
        const message = failure(result, 'Could not save the class');
        if (message) return message;
        onDone();
      }}
    >
      <Field label="Name" name="name" required maxLength={120} defaultValue={series.name} />
      <Field
        label="Capacity"
        name="capacity"
        type="number"
        min={1}
        max={1000}
        required
        defaultValue={series.capacity}
        hint="Name, capacity, coaches and type also change on sessions that have not started. Those with a substitute keep them."
      />
      <CoachFields
        current={series.coaches}
        question={() => ({
          key: series.id,
          ask: () => api.GET('/v1/orgs/{orgId}/class-series/{seriesId}/coach-candidates', { params: { path: { orgId, seriesId: series.id } } }),
        })}
      />
      <ClassTypeSelect current={series.classType} />
      <ProgramSelect defaultValue={series.programId} />
      <Field
        label="End date (optional)"
        type="date"
        min={series.startsOn}
        value={endsOn}
        onChange={(event) => setEndsOn(event.target.value)}
        hint="Leave empty to keep the class running."
      />
      <Checkbox
        checked={active}
        onChange={(event) => setActive(event.target.checked)}
        label="Active"
        hint="Untick to deactivate: the class stops appearing on the schedule."
      />
      {(pausing || shortening) && (
        <div className="space-y-2 rounded-md border border-warning/35 bg-warning-soft p-3 text-warning">
          <p className="text-sm">
            {pausing
              ? 'Deactivating cancels every upcoming session of this class.'
              : 'Ending the class cancels its sessions after the end date.'}{' '}
            Their bookings are canceled and credits returned. Canceled sessions do not come back if you extend or reactivate the class later.
          </p>
          <Checkbox name="confirmCancel" label="Cancel those sessions" />
        </div>
      )}
      <p className="text-xs text-muted">Days, start time and location cannot be changed here; end this class and create a new one instead.</p>
    </Form>
  );
}

/** Who could coach a class that does not exist yet. */
const askCoaches = (orgId: string, body: Body<'/v1/orgs/{orgId}/coach-candidates', 'post'>) => ({
  key: JSON.stringify(body),
  ask: () => api.POST('/v1/orgs/{orgId}/coach-candidates', { params: { path: { orgId } }, body }),
});

export function SeriesForm({ locations, onCancel, onDone }: { locations: Location[]; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const [locationId, setLocationId] = useState(locations[0]!.id);
  const zone = locations.find((l) => l.id === locationId)?.timezone;
  return (
    <Form
      submit="Create class"
      busy="Creating…"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const weekdays = form.getAll('weekdays').map(Number);
        if (weekdays.length === 0) return 'Choose at least one day of the week.';
        const duration = wholeNumber(form, 'durationMinutes');
        if (duration === null || Number.isNaN(duration) || duration < 5 || duration > 600) return 'Duration must be between 5 and 600 minutes.';
        const capacity = wholeNumber(form, 'capacity');
        if (capacity === null || Number.isNaN(capacity) || capacity < 1) return 'Capacity must be a whole number of at least 1.';
        const startsOn = text(form, 'startsOn');
        const startTime = text(form, 'startTime');
        if (!startsOn || !startTime) return 'Choose a start date and a start time.';
        const endsOn = text(form, 'endsOn');
        if (endsOn && endsOn < startsOn) return 'The end date cannot be before the start date.';
        const description = text(form, 'description');
        const { coachUserId, assistantUserIds } = chosenCoaches(form);
        const classTypeId = text(form, 'classTypeId');
        const programId = text(form, 'programId');
        const result = await api.POST('/v1/orgs/{orgId}/class-series', {
          params: { path: { orgId } },
          body: {
            locationId,
            name: text(form, 'name') ?? '',
            weekdays,
            startTime: startTime.slice(0, 5),
            durationMinutes: duration,
            capacity,
            startsOn,
            ...(endsOn ? { endsOn } : {}),
            ...(description ? { description } : {}),
            ...(coachUserId ? { coachUserId } : {}),
            assistantUserIds,
            ...(classTypeId ? { classTypeId } : {}),
            ...(programId ? { programId } : {}),
          },
        });
        const message = failure(result, 'Could not create the class');
        if (message) return message;
        onDone();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Class name" name="name" required maxLength={120} placeholder="e.g. Morning strength" />
        <LocationSelect locations={locations} value={locationId} onChange={setLocationId} />
      </div>
      <fieldset>
        <legend className="text-sm font-semibold">Days of the week</legend>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <label key={d} className="flex items-center gap-1.5 text-sm coarse:min-h-11">
              <input type="checkbox" name="weekdays" value={d} className="h-4.5 w-4.5 accent-(--oj-brand)" />
              {WEEKDAYS[d]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Start time" name="startTime" type="time" required defaultValue="18:00" />
        <Field label="Duration (minutes)" name="durationMinutes" type="number" min={5} max={600} required defaultValue={60} />
        <Field label="Capacity" name="capacity" type="number" min={1} max={1000} required defaultValue={12} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="First day" name="startsOn" type="date" required defaultValue={todayIn(zone)} />
        <Field label="Last day (optional)" name="endsOn" type="date" hint="Leave empty to run until you end it" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <ClassTypeSelect />
        <ProgramSelect />
      </div>
      <CoachFields
        question={(form) => {
          const weekdays = form.getAll('weekdays').map(Number);
          const [startTime, startsOn, durationMinutes] = [text(form, 'startTime'), text(form, 'startsOn'), Number(form.get('durationMinutes'))];
          if (!weekdays.length || !startTime || !startsOn || !(durationMinutes >= 5 && durationMinutes <= 600)) return null;
          return askCoaches(orgId, {
            locationId,
            classTypeId: text(form, 'classTypeId') ?? null,
            durationMinutes,
            series: { weekdays, startTime: startTime.slice(0, 5), startsOn, endsOn: text(form, 'endsOn') ?? null },
          });
        }}
      />
      <Textarea label="Description (optional)" name="description" rows={2} maxLength={2000} />
      <p className="text-xs text-muted">Sessions for the next four weeks are added to the schedule straight away, and the window is kept filled daily.</p>
    </Form>
  );
}

export function SessionForm({ locations, onCancel, onDone }: { locations: Location[]; onCancel: () => void; onDone: () => void }) {
  const { orgId } = useStaff();
  const [locationId, setLocationId] = useState(locations[0]!.id);
  const zone = locations.find((l) => l.id === locationId)!.timezone;
  const inAnHour = new Date(Date.now() + 3_600_000);
  return (
    <Form
      submit="Create session"
      busy="Creating…"
      onCancel={onCancel}
      onSubmit={async (form) => {
        const date = text(form, 'date');
        const time = text(form, 'time');
        if (!date || !time) return 'Choose a date and a start time.';
        const duration = wholeNumber(form, 'durationMinutes');
        if (duration === null || Number.isNaN(duration) || duration < 5 || duration > 600) return 'Duration must be between 5 and 600 minutes.';
        const capacity = wholeNumber(form, 'capacity');
        if (capacity === null || Number.isNaN(capacity) || capacity < 1) return 'Capacity must be a whole number of at least 1.';
        const { coachUserId, assistantUserIds } = chosenCoaches(form);
        const classTypeId = text(form, 'classTypeId');
        const result = await api.POST('/v1/orgs/{orgId}/class-sessions', {
          params: { path: { orgId } },
          body: {
            locationId,
            name: text(form, 'name') ?? '',
            startsAt: zonedToInstant(date, time.slice(0, 5), zone).toISOString(),
            durationMinutes: duration,
            capacity,
            ...(coachUserId ? { coachUserId } : {}),
            assistantUserIds,
            ...(classTypeId ? { classTypeId } : {}),
          },
        });
        const message = failure(result, 'Could not create the session');
        if (message) return message;
        onDone();
      }}
    >
      <Field label="Session name" name="name" required maxLength={120} placeholder="e.g. Saturday workshop" />
      <LocationSelect locations={locations} value={locationId} onChange={setLocationId} />
      <div key={zone} className="grid gap-4 sm:grid-cols-2">
        <Field label="Date" name="date" type="date" required defaultValue={dayKey(inAnHour, zone)} />
        <Field label="Start time" name="time" type="time" required defaultValue={timeKey(inAnHour, zone)} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Duration (minutes)" name="durationMinutes" type="number" min={5} max={600} required defaultValue={60} />
        <Field label="Capacity" name="capacity" type="number" min={1} max={1000} required defaultValue={12} />
      </div>
      <ClassTypeSelect />
      <CoachFields
        question={(form) => {
          const [date, time, durationMinutes] = [text(form, 'date'), text(form, 'time'), Number(form.get('durationMinutes'))];
          if (!date || !time || !(durationMinutes >= 5 && durationMinutes <= 600)) return null;
          return askCoaches(orgId, {
            locationId,
            classTypeId: text(form, 'classTypeId') ?? null,
            durationMinutes,
            startsAt: zonedToInstant(date, time.slice(0, 5), zone).toISOString(),
          });
        }}
      />
    </Form>
  );
}
