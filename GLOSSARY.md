# Webpify

Strapi plugin that converts PNG, JPG, and JPEG images in the Media Library to WebP. It converts new images on upload, and turns existing media into tracked pairs by keeping the original and migrating its usages.

## Language

### Files

**Original**:
A PNG, JPG, or JPEG media file targeted for conversion.
_Avoid_: Source, old file

**WebP copy**:
A separate WebP media file created from an Original during bulk conversion.
_Avoid_: Derivative, variant, format (in Strapi, "format" means responsive sizes like thumbnail/small/medium/large)

**Pair**:
The Original → WebP copy link recorded by bulk conversion. Files that happen to share a similar name without being created by the plugin are not a Pair.
_Avoid_: Duplicate, copy (in the sense of a duplicated content entry)

### Usage

**Usage**:
A reference from a content entry to a media file, either through a media field relation or an inline URL in a text field.
_Avoid_: Reference, relation

**Usage migration**:
Moving all usages of an Original to its WebP copy.
_Avoid_: Replacement, replace

**Revert**:
Moving usages in a Pair back from the WebP copy to the Original and deleting the WebP copy.
_Avoid_: Undo, rollback

### Conversion

**Upload-time conversion**:
Converting an uploaded image to WebP before it is persisted in Strapi; the Original is not kept and no Pair is created.
_Avoid_: Automatic conversion

**Candidate**:
An Original eligible for bulk conversion: a PNG, JPG, or JPEG file not in an excluded folder and without an existing Pair.

**Bulk conversion**:
A background job that creates WebP copies for existing Originals in the Media Library and migrates their usages.
_Avoid_: Migration, batch job

**Conversion options**:
The settings that shape one conversion: quality, lossless for PNG **Originals**, metadata handling, and maximum dimensions. Defaults come from plugin settings; an upload or a **Bulk conversion** can override them for all of its files.
_Avoid_: Preset, profile, per-file settings

**Comparison**:
An on-demand side-by-side or slider view of an image before and after conversion with the current **Conversion options**, rendered by the real converter. It saves nothing.
_Avoid_: Preview (on its own), diff
