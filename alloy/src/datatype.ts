import type {Recorded} from "./results"

/**
 * An Alloy document: a title, its source text (plain Alloy paragraphs and
 * concept specifications side by side), and the latest verdict of each
 * command, by command key, stamped with the hash of the text it was found
 * for (results.ts).
 */
export type AlloyDoc = {title: string; source: string; results?: Record<string, Recorded>}

export const EXAMPLE = `-- Concepts, in the sense of Daniel Jackson's "The Essence of Software".
-- Each concept elaborates into Alloy; run and check its commands alongside.

concept Upvote [Item, User]
purpose
  rank items by popularity
state
  upvotes, downvotes: Item -> set User
actions
  upvote (i: Item, u: User)
    when u not in i.upvotes
    upvotes += i -> u
    downvotes -= i -> u
  downvote (i: Item, u: User)
    when u not in i.downvotes
    downvotes += i -> u
    upvotes -= i -> u
  unvote (i: Item, u: User)
    upvotes -= i -> u
    downvotes -= i -> u
principle
  after upvote(i, u) then u in i.upvotes until downvote(i, u) or unvote(i, u)
invariant
  no upvotes & downvotes

-- Plain Alloy works alongside, and can talk about a concept's states.
pred popular[s: UpvoteState, i: Item] { #i.(s.upvotes) > #i.(s.downvotes) }
show_popular: run { some s: UpvoteState, i: Item | popular[s, i] } for 3 but 4 UpvoteState
`

export const AlloyDatatype = {
	init(doc: AlloyDoc) {
		doc.title = "Alloy model"
		doc.source = EXAMPLE
		doc.results = {}
	},
	getTitle(doc: AlloyDoc) {
		return doc.title || "Alloy model"
	},
	setTitle(doc: AlloyDoc, title: string) {
		doc.title = title
	},
	markCopy(doc: AlloyDoc) {
		doc.title = `Copy of ${AlloyDatatype.getTitle(doc)}`
	},
	/** the model's text, for a tool that wants it as source */
	asSource(doc: AlloyDoc, format: string): string | null {
		return format === "als" && typeof doc?.source === "string" ? doc.source : null
	},
}
