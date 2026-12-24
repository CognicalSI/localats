/* Mind the Gap: the words of a career. Marks in a line give a word its behaviour:
   ~buzzword~ crumbles, ^promoted^ launches, &remote& floats, %restructured% sinks the whole line. */

export const openingLine = "Sorry, the page you wanted should be right";
export const secondLine = "here. It has moved on to a new role";

export const strongLines = [
  "Cut build time from 40 minutes to 9",
  "Shipped search to 3 million readers",
  "Moved 12 services to Kubernetes",
  "Halved the cloud bill in one quarter",
  "Wrote the runbook everyone still uses",
  "Kept checkout up on Black Friday",
  "Mentored 4 juniors, and 3 now lead teams",
  "Deleted 60,000 lines and nobody noticed",
  "Fixed the login bug from 2014",
  "Answered the pager, then fixed the cause",
  "Rewrote the docs and tickets fell 30%",
  "Found the memory leak on a Friday",
  "Migrated the database with no downtime",
  "Made the tests pass for the right reason",
  "Took page load from 6 seconds to 1",
  "Built the export that finance asked for",
];

export const buzzwordLines = [
  "Drove cross-team ~synergy~ in 5 offices",
  "Known as the ~rockstar~ of the data team",
  "Worked as a ~results-driven~ engineer in Oslo",
  "Brought some ~world-class~ energy to standup",
  "Often wore ~many hats~ in a team of 6",
  "Hired as the ~go-getter~ behind the new API",
  "Always a true ~team player~ in code review",
  "Took a more ~strategic~ view of the backlog",
  "Became the ~guru~ of release day",
  "Wrote SQL like a ~ninja~ every quarter",
  "Kept a very ~dynamic~ roadmap on schedule",
  "Relied on ~cutting-edge~ tools to ship on time",
  "Praised as a ~self-starter~ who also finished",
  "Seriously ~passionate~ about clean interfaces",
];

export const promotedLines = [
  "Did the work, and got ^promoted^",
  "Fixed production at 3 am, then got ^promoted^",
  "Said no, kindly, and got ^promoted^",
  "Trained a replacement and got ^promoted^",
];

export const remoteLines = [
  "Went fully &remote& and shipped from a train",
  "Joined a &remote& team across 9 time zones",
  "Stayed &remote& and still knew everyone",
];

export const restructuredLines = [
  "Kept shipping while %restructured% again",
  "Saw the team %restructured% twice in May",
  "Got %restructured% into a better team",
];

/** What a gap was for. Every one is a fair reason, which is rather the point. */
export const gapReasons = [
  "Raised a human", "Took a breath", "Cared for a parent", "Learned to bake", "Moved countries",
  "Went back to school", "Got well again", "Walked a long way", "Wrote half a novel", "Waited for the right job",
];

export const skills = [
  "Python", "SQL", "Rust", "Figma", "Go", "Git", "React", "Linux", "Docker", "Writing", "Listening", "Testing",
  "Terraform", "GraphQL", "Mentoring", "Postgres", "Swift", "Patience", "Kafka", "Design",
];

/** What to write in place of the word that gave way. */
export const advice: Record<string, string> = {
  synergy: "Say which teams worked together, and what they shipped.",
  rockstar: "Name the work and let it do the bragging.",
  "results-driven": "Drop the adjective and give the result.",
  "world-class": "Say who used it, and how many of them.",
  "many hats": "Name the two hats this job needs.",
  "go-getter": "Show one thing you started and finished.",
  "team player": "Say who you worked with and what came of it.",
  strategic: "Describe the choice you made, and why.",
  guru: "Say how long you have done it, and where.",
  ninja: "Name the tool and what you built with it.",
  dynamic: "Cut it. The line is stronger without it.",
  "cutting-edge": "Name the tool and what it changed.",
  "self-starter": "Show a project nobody asked you for.",
  passionate: "Show the hours: a project, a talk, a fix.",
};
export const gapAdvice = "Good careers have gaps. On a résumé, one honest line covers it.";

const titles: Array<[number, string]> = [
  [0, "Intern"], [1, "Junior"], [3, "Mid-level"], [6, "Senior"], [10, "Lead"],
  [15, "Principal"], [21, "Director"], [28, "Vice president"], [35, "Advisor"], [40, "Retired"],
];
export const retirement = 40;
export const titleIndex = (years: number) => titles.findLastIndex(([from]) => years >= from);
export const titleFor = (years: number) => titles[titleIndex(years)][1];
