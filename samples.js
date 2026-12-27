// Sample meetings for the Capture screen. These only fill in the form:
// the commitments always come from the live AI extraction.
// `icon` is the id of an SVG symbol in index.html.
const SAMPLE_MEETINGS = [
  {
    id: 'product-sync',
    card: 'Weekly Product Sync',
    description: 'Clear owners and deadlines.',
    icon: 'icon-calendar',
    title: 'Weekly Product Sync',
    notes: [
      'Sarah: We are on track for the upcoming product release.',
      'Michael: I will finalize the release notes by Friday.',
      'Priya: I will complete the regression testing by Thursday.',
      "David: I'll send the updated deployment checklist by tomorrow.",
      'Sarah: I will schedule the customer demonstration for next Monday.',
      'Michael: We discussed updating the dashboard colors, but we decided to leave them unchanged for now.',
      'Priya: The previous performance testing was completed yesterday.',
    ].join('\n'),
  },
  {
    id: 'project-escalation',
    card: 'Project Escalation',
    description: 'Urgent actions and changing deadlines.',
    icon: 'icon-alert',
    title: 'Production Readiness Escalation',
    notes: [
      'James: We have a critical production readiness issue that could delay our launch.',
      'Alex: I will resolve the authentication defect by tomorrow. This is our highest priority.',
      'Rachel: I will complete the security assessment by Wednesday.',
      'Daniel: I will submit the infrastructure readiness report by Friday. Actually, we need it earlier. I will deliver it by Thursday instead.',
      'James: Someone needs to coordinate the disaster recovery exercise before the release.',
      'Rachel: The database migration was completed last week.',
      'Alex: We considered postponing the launch, but no decision was made.',
    ].join('\n'),
  },
  {
    id: 'ambiguous-discussion',
    card: 'Ambiguous Discussion',
    description: 'Missing owners and uncertain commitments.',
    icon: 'icon-message',
    title: 'Strategic Planning Discussion',
    notes: [
      'Emily: We should probably revisit the vendor contract sometime soon.',
      'Robert: I might be able to look into that, but I need to check my availability.',
      'Sophia: Someone needs to prepare the quarterly presentation before our next leadership meeting.',
      'David: I will send the revised financial forecast by next Friday.',
      'Emily: We should explore using AI for customer support in the future.',
      'Robert: I will confirm the vendor renewal pricing by tomorrow.',
      'Sophia: We discussed hiring additional resources but decided to revisit that next quarter.',
    ].join('\n'),
  },
];

// The Cross-Meeting Demo: three related meetings, dated around the day the demo starts.
// Like the samples, these are only notes. Every result comes from the live AI.
const DEMO_CARD = {
  id: 'cross-meeting-demo',
  card: 'Cross-Meeting Demo',
  description: 'Watch commitments evolve across three meetings.',
  icon: 'icon-nodes',
};

function demoMeetings(start) {
  const [year, month, day] = start.split('-').map(Number);
  const at = (offset) => new Date(year, month - 1, day + offset);
  const on = (offset) => at(offset).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  return [
    {
      title: 'Project Kickoff',
      date: todayIso(at(-14)),
      notes: [
        `Priya: I will submit the revised project budget by ${on(-7)}.`,
        `Alex: I will prepare the production deployment checklist by ${on(3)}.`,
        `Rachel: I will complete the security assessment by ${on(-2)}.`,
        `Michael: I will finalize the vendor assessment by ${on(2)}.`,
      ].join('\n'),
    },
    {
      title: 'Weekly Project Review',
      date: todayIso(at(-7)),
      notes: [
        `Priya: I need additional time to finish the revised project budget. I will submit it by ${on(-1)}.`,
        'James: I will take over the production deployment checklist from Alex and keep the original deadline.',
        'Rachel: The security assessment is still in progress.',
        'Michael: The vendor assessment is blocked until the legal team approves the contract.',
      ].join('\n'),
    },
    {
      title: 'Leadership Follow-Up',
      date: todayIso(at(0)),
      notes: [
        `Priya: I will need another extension for the revised project budget. I will deliver it by ${on(5)}.`,
        'Rachel: I completed the security assessment yesterday.',
        `James: I am still responsible for preparing the production deployment checklist by ${on(3)}.`,
        `Sophia: I will prepare the executive project status report by ${on(4)}.`,
      ].join('\n'),
    },
  ];
}
