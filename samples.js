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
