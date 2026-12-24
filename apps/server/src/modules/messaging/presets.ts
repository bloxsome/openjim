import type { Conditions, Trigger } from './automations.js';

/**
 * Ready-made automations. Choosing one copies it: the gym gets its own
 * templates and a paused automation to look over, and later changes here do
 * not reach copies already made.
 */
export interface Preset {
  key: string;
  name: string;
  description: string;
  trigger: Trigger;
  conditions: Conditions;
  steps: Array<{ delayHours: number; template: { name: string; category: 'transactional' | 'marketing'; subject: string; body: string } }>;
}

const DAY = 24;

export const PRESETS: Preset[] = [
  {
    key: 'lead_follow_up',
    name: 'New lead follow-up',
    description: 'Three emails to a new lead: at once, after two days and after a week. Stops when they book a free trial, become a member or are marked as lost.',
    trigger: { type: 'lead_created' },
    conditions: { personStatus: ['lead'] },
    steps: [
      {
        delayHours: 0,
        template: {
          name: 'Lead: thanks for your interest', category: 'marketing',
          subject: 'Thanks for your interest in {{gym.name}}',
          body: 'Hi {{person.firstName}},\n\nThanks for getting in touch. We would love to show you around, whatever your experience.\n\nTell us what you would like to do, and we will help you pick a class that suits you.\n\n[See the schedule]({{gym.url}})\n\nThe team at {{gym.name}}',
        },
      },
      {
        delayHours: 2 * DAY,
        template: {
          name: 'Lead: any questions?', category: 'marketing',
          subject: 'Any questions, {{person.firstName}}?',
          body: 'Hi {{person.firstName}},\n\nStarting somewhere new can feel like a big step. If you are wondering what to bring, which class to choose or whether you are fit enough (you are), just ask us.\n\n[Find a class]({{gym.url}})\n\nThe team at {{gym.name}}',
        },
      },
      {
        delayHours: 5 * DAY,
        template: {
          name: 'Lead: still welcome', category: 'marketing',
          subject: 'Your first visit to {{gym.name}}',
          body: 'Hi {{person.firstName}},\n\nIf you are still thinking about it, the easiest way to find out is to come by once. We will make sure you know where everything is.\n\n[Plan my first visit]({{gym.url}})\n\nThis is the last of these emails. You are always welcome.\n\nThe team at {{gym.name}}',
        },
      },
    ],
  },
  {
    key: 'welcome',
    name: 'Welcome new members',
    description: 'Three emails to a new member: a welcome at once, tips after three days and a check on how it is going after two weeks.',
    trigger: { type: 'member_joined' },
    conditions: { personStatus: ['active'] },
    steps: [
      {
        delayHours: 0,
        template: {
          name: 'Welcome: getting started', category: 'transactional',
          subject: 'Welcome to {{gym.name}}',
          body: 'Hi {{person.firstName}},\n\nYou are now a member of {{gym.name}}. We are glad to have you.\n\n[Book classes and see my membership]({{gym.url}})\n\nSee you soon,\nThe team at {{gym.name}}',
        },
      },
      {
        delayHours: 3 * DAY,
        template: {
          name: 'Welcome: first weeks', category: 'marketing',
          subject: 'Making the most of your first weeks',
          body: 'Hi {{person.firstName}},\n\nA few things that help in the first weeks: book your classes ahead so they are in your calendar, start lighter than you think you need to, and tell the coach that you are new.\n\n[Book my next class]({{gym.url}})\n\nThe team at {{gym.name}}',
        },
      },
      {
        delayHours: 11 * DAY,
        template: {
          name: 'Welcome: how is it going?', category: 'marketing',
          subject: 'How is it going, {{person.firstName}}?',
          body: 'Hi {{person.firstName}},\n\nYou have been with us for two weeks. How is it going? If something could be better, or you would like help choosing classes, talk to us at the desk.\n\n[See the schedule]({{gym.url}})\n\nThe team at {{gym.name}}',
        },
      },
    ],
  },
  {
    key: 'miss_you',
    name: 'We miss you',
    description: 'One email to an active member who has not checked in for 14 days. Once each time they stay away.',
    trigger: { type: 'no_checkin', days: 14 },
    conditions: { personStatus: ['active'] },
    steps: [
      {
        delayHours: 0,
        template: {
          name: 'We miss you', category: 'marketing',
          subject: 'We miss you, {{person.firstName}}',
          body: 'Hi {{person.firstName}},\n\nWe have not seen you for a couple of weeks and hope all is well. Life gets busy, and one class is a good way back in.\n\n[Book a class]({{gym.url}})\n\nIf something is keeping you away, tell us. We are happy to help.\n\nThe team at {{gym.name}}',
        },
      },
    ],
  },
  {
    key: 'win_back',
    name: 'Win back former members',
    description: 'Two emails after a membership ends: after a week and a month later. Stops if they come back as a member.',
    trigger: { type: 'membership_ended' },
    conditions: {},
    steps: [
      {
        delayHours: 7 * DAY,
        template: {
          name: 'Win-back: thank you', category: 'marketing',
          subject: 'Thank you for training with us',
          body: 'Hi {{person.firstName}},\n\nThank you for your time at {{gym.name}}. If there is anything we could have done better, we would like to hear it.\n\nAnd if you ever want to come back, the door is open.\n\n[See the memberships]({{gym.url}})\n\nThe team at {{gym.name}}',
        },
      },
      {
        delayHours: 30 * DAY,
        template: {
          name: 'Win-back: come and train again', category: 'marketing',
          subject: 'Fancy a class at {{gym.name}}?',
          body: 'Hi {{person.firstName}},\n\nIt has been a while. If you feel like training again, there is a place for you, and nobody minds if you start slowly.\n\n[See what is on]({{gym.url}})\n\nThe team at {{gym.name}}',
        },
      },
    ],
  },
  {
    key: 'pack_low',
    name: 'Class pack running low',
    description: 'One email when two classes are left on a pack. Once per pack.',
    trigger: { type: 'credits_left', credits: 2 },
    conditions: {},
    steps: [
      {
        delayHours: 0,
        template: {
          name: 'Class pack running low', category: 'transactional',
          subject: 'Your class pack is nearly used up',
          body: 'Hi {{person.firstName}},\n\nThere are only a couple of classes left on your pack at {{gym.name}}. When you are ready for a new one, we are happy to help.\n\n[View my pack]({{gym.url}})\n\nThe team at {{gym.name}}',
        },
      },
    ],
  },
];
