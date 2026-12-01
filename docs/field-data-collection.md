# Field data collection

The public map should show real, reviewed spots before Park Off is shared. This document is the plan, the capture rules and the log for that collection. It tracks issue #46.

## Targets

| Target | Goal | Result so far |
|---|---|---|
| Approved spots on the live map | 40 or more | 0 |
| Zones covered | 2 or 3 | 0 |
| Photos of poles with 2 or more panels | 10 or more | 0 |
| Poles with 2 or more panels read fully correctly | Record x of y | Not measured yet |

Update the last column as the log below fills in.

## Zones

Pick a zone when you start and put your name beside it, so two people do not walk the same streets.

| Zone | Rough area | Collector | Status |
|---|---|---|---|
| Downtown core | Barrington, Granville, Hollis and Lower Water, between Cogswell and Morris | Not assigned | Not started |
| Spring Garden and South Park | Spring Garden Road and South Park Street, with the side streets between them | Not assigned | Not started |
| Dalhousie Studley campus area | University Avenue, Coburg Road, LeMarchant and Robie around the campus | Not assigned | Not started |

The street lists are a starting point. Adjust them to what you actually walk and update the table.

## Capture rules

1. **One pole per submission, all panels in frame.** If a pole carries three panels, all three go in one photo.
2. **Stand 2 to 3 m from the pole.** Retake the photo if it is blurry or taken at an angle.
3. **Avoid faces and licence plates.** Wait for people to pass, or reframe.
4. **Submit from `/submit` on the live site**, standing at the pole. The location saved with the photo is where the spot will be pinned.
5. **Check the location before you submit.** If the app shows a location accuracy and warns that it is poor, step into the open and try again. Spots within 15 m of each other are merged on approval, so a pin that is off by more than that can land on the wrong sign.

## Same day review

Review each batch in `/admin` on the day it was collected, while you still remember the poles.

1. Open the Submissions tab and expand a pending submission.
2. Compare the extracted rules with the photo, panel by panel. Check the type, days, hours, time limit, cost and arrow direction.
3. Open the location in Google Maps and check the pin sits on the pole.
4. Approve it, or reject it with a note saying why. If the app says the approval was merged into an existing nearby spot, record that.
5. Add a row to the log below.

Any extraction mistake that repeats across photos gets its own bug issue with the photo attached. Put the issue number in the log.

## Log

One row per submission.

| # | Date | Zone | Street or landmark | Panels on pole | Rules expected | Rules extracted | Arrows correct (y/n) | Accuracy shown (m) | Pin to pole (m) | Outcome | Notes or issue |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | | | | | | | | | | | |
| 2 | | | | | | | | | | | |
| 3 | | | | | | | | | | | |
| 4 | | | | | | | | | | | |
| 5 | | | | | | | | | | | |
| 6 | | | | | | | | | | | |
| 7 | | | | | | | | | | | |
| 8 | | | | | | | | | | | |
| 9 | | | | | | | | | | | |
| 10 | | | | | | | | | | | |

How to fill it in:

- **Rules expected** is the number of separate rules you count on the pole. **Rules extracted** is the number the app listed.
- **Arrows correct** is `y` when every arrow direction matches the sign, `n` when any is wrong, and `-` when the sign has no arrows.
- **Accuracy shown** is the location accuracy the app displayed before you submitted. Leave it blank if the app did not show one.
- **Pin to pole** is your estimate of the distance between the saved pin and the real pole, from the Google Maps check. This column and the previous one are also the field test that issue #35 asks for.
- **Outcome** is `approved`, `rejected` or `merged`.

## Results

Fill this in when collection is done.

- **Approved spots on the live map:**
- **Zones covered:**
- **Poles with 2 or more panels:** read fully correctly on _ of _
- **Median accuracy shown, and median pin to pole distance:**
- **Does the 15 m merge radius still look right?**
- **Bug issues filed for repeated mistakes:**

## Checks after approval

Approved submissions should also appear in `training_examples`, because the newest five are sent to Gemini as worked examples for the next reading. A submission that was approved with no extracted rules is not saved as an example.

Run these in the Supabase SQL editor after a review session:

```sql
-- Spots created from community submissions that are live on the map
select count(*) from parking_spots where is_active and source_type = 'user';

-- Approved submissions, and how many produced a training example
select
  (select count(*) from sign_submissions where status = 'approved') as approved_submissions,
  (select count(*) from training_examples) as training_examples;
```

The first number can be lower than the count of approved submissions, because approvals within 15 m of an existing spot are merged into it.
