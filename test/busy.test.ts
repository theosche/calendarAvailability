import { describe, expect, it } from 'vitest';
import { computeBusy, mergeIntervals } from '../src/busy.js';
import { allFixtures, fixture } from './helpers.js';

const TZ = 'Europe/Zurich';
const JAN = { start: new Date('2027-01-01T00:00:00+01:00'), end: new Date('2027-02-01T00:00:00+01:00') };
const MAR = { start: new Date('2027-03-01T00:00:00+01:00'), end: new Date('2027-04-01T00:00:00+02:00') };
const busy = (names: string[], range = JAN) => computeBusy(names.map(fixture), range, TZ);

describe('computeBusy', () => {
  it('événement simple', () => {
    expect(busy(['simple'])).toEqual([
      { start: '2027-01-12T10:00:00+01:00', end: '2027-01-12T12:00:00+01:00', allDay: false },
    ]);
  });

  it('événements journée entière (avec et sans DTEND)', () => {
    expect(busy(['allday'])).toEqual([
      { start: '2027-01-15', end: '2027-01-16', allDay: true },
      { start: '2027-01-18', end: '2027-01-19', allDay: true },
    ]);
  });

  it('événements multi-jours (horaire et journée entière)', () => {
    expect(busy(['multiday'])).toEqual([
      { start: '2027-01-20T18:00:00+01:00', end: '2027-01-22T09:00:00+01:00', allDay: false },
      { start: '2027-01-26', end: '2027-01-29', allDay: true },
    ]);
  });

  it('récurrence hebdomadaire avec EXDATE', () => {
    const r = busy(['weekly-exdate']);
    expect(r.map((i) => i.start)).toEqual([
      '2027-01-04T09:00:00+01:00',
      // 2027-01-11 excluded by EXDATE
      '2027-01-18T09:00:00+01:00',
      '2027-01-25T09:00:00+01:00',
    ]);
    expect(r.every((i) => !i.allDay && i.end.includes('T10:00:00'))).toBe(true);
  });

  it('récurrence sans fin : seules les occurrences de la plage sont renvoyées', () => {
    const feb = { start: new Date('2027-02-01T00:00:00+01:00'), end: new Date('2027-03-01T00:00:00+01:00') };
    expect(busy(['weekly-exdate'], feb)).toHaveLength(4);
  });

  it('occurrence déplacée (RECURRENCE-ID) et occurrence annulée', () => {
    expect(busy(['recurrence-id'])).toEqual([
      { start: '2027-01-06T14:00:00+01:00', end: '2027-01-06T15:00:00+01:00', allDay: false },
      // 13 Jan moved to 14 Jan 16:00
      { start: '2027-01-14T16:00:00+01:00', end: '2027-01-14T17:00:00+01:00', allDay: false },
      // 20 Jan cancelled
      { start: '2027-01-27T14:00:00+01:00', end: '2027-01-27T15:00:00+01:00', allDay: false },
    ]);
  });

  it('occurrence déplacée dans la plage depuis l’extérieur', () => {
    const range = { start: new Date('2027-01-14T00:00:00+01:00'), end: new Date('2027-01-15T00:00:00+01:00') };
    expect(busy(['recurrence-id'], range)).toEqual([
      { start: '2027-01-14T16:00:00+01:00', end: '2027-01-14T17:00:00+01:00', allDay: false },
    ]);
  });

  it('ignore TRANSPARENT, CANCELLED, durée nulle, VTODO et VJOURNAL', () => {
    expect(busy(['ignored'])).toEqual([]);
  });

  it('changement d’heure Europe/Zurich', () => {
    expect(busy(['dst'], MAR)).toEqual([
      // DTSTART UTC + DURATION
      { start: '2027-03-10T10:00:00+01:00', end: '2027-03-10T11:30:00+01:00', allDay: false },
      { start: '2027-03-21T10:00:00+01:00', end: '2027-03-21T11:00:00+01:00', allDay: false },
      // 01:30 CET → 03:30 CEST = 1 real hour
      { start: '2027-03-28T01:30:00+01:00', end: '2027-03-28T03:30:00+02:00', allDay: false },
      // weekly occurrence keeps 10:00 wall-clock time after the switch
      { start: '2027-03-28T10:00:00+02:00', end: '2027-03-28T11:00:00+02:00', allDay: false },
      { start: '2027-04-04T10:00:00+02:00', end: '2027-04-04T11:00:00+02:00', allDay: false },
    ].filter((i) => i.start < '2027-04-01'));
  });

  it('TZID sans VTIMEZONE (résolu via la base IANA)', () => {
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:x', 'DTSTAMP:20261201T000000Z',
      'DTSTART;TZID=Europe/Zurich:20270701T100000', 'DTEND;TZID=Europe/Zurich:20270701T110000',
      'END:VEVENT', 'END:VCALENDAR',
    ].join('\r\n');
    const r = computeBusy([ics], { start: new Date('2027-07-01T00:00:00Z'), end: new Date('2027-07-02T00:00:00Z') }, TZ);
    expect(r).toEqual([{ start: '2027-07-01T10:00:00+02:00', end: '2027-07-01T11:00:00+02:00', allDay: false }]);
  });

  it('fusionne les chevauchements et les créneaux contigus', () => {
    expect(busy(['overlap'])).toEqual([
      { start: '2027-01-25T10:00:00+01:00', end: '2027-01-25T13:00:00+01:00', allDay: false },
      { start: '2027-01-25T15:00:00+01:00', end: '2027-01-25T16:00:00+01:00', allDay: false },
    ]);
  });

  it('ignore les objets illisibles sans planter', () => {
    expect(computeBusy(['pas du tout ical', fixture('simple')], JAN, TZ)).toHaveLength(1);
  });
});

describe('mergeIntervals', () => {
  it('fusionne séparément journées entières et créneaux horaires', () => {
    expect(
      mergeIntervals(
        [
          { start: '2027-01-01', end: '2027-01-03', allDay: true },
          { start: '2027-01-03', end: '2027-01-04', allDay: true },
          { start: '2027-01-02T10:00:00+01:00', end: '2027-01-02T11:00:00+01:00', allDay: false },
          { start: '2027-01-02T09:00:00Z', end: '2027-01-02T10:30:00Z', allDay: false },
        ],
        TZ,
      ),
    ).toEqual([
      { start: '2027-01-01', end: '2027-01-04', allDay: true },
      { start: '2027-01-02T10:00:00+01:00', end: '2027-01-02T11:30:00+01:00', allDay: false },
    ]);
  });
});

describe('confidentialité', () => {
  const all = computeBusy(allFixtures(), { start: new Date('2027-01-01T00:00:00Z'), end: new Date('2027-05-01T00:00:00Z') }, TZ);

  it('ne renvoie que les clés start, end, allDay', () => {
    expect(all.length).toBeGreaterThan(10);
    for (const i of all) {
      expect(Object.keys(i).sort()).toEqual(['allDay', 'end', 'start']);
      expect(typeof i.start).toBe('string');
      expect(typeof i.end).toBe('string');
      expect(typeof i.allDay).toBe('boolean');
    }
  });

  it('aucune donnée SUMMARY / DESCRIPTION / LOCATION / UID / participant ne fuit', () => {
    const json = JSON.stringify(all);
    for (const needle of ['SECRET', '@test', 'example.com', 'Réunion', 'PRIVATE', 'mailto']) {
      expect(json).not.toContain(needle);
    }
  });
});
