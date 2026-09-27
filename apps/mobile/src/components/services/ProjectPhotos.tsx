/**
 * A request's photos (TASK-094f · `SVC-1`, feature map §21 row 1 "photos"; the
 * web's `project-photos.tsx`).
 *
 * ## Uploaded against the draft, then attached
 *
 * A photo is `service_project` media owned by the project, so the project has
 * to exist first; the upload goes to `POST /media`, and the draft is then
 * rewritten whole with the new list (`serviceProjectRewriteOf`, the web's
 * body). Removing one is the same rewrite without it. The API checks that each
 * id is this project's own upload (`photo_not_owned`), so nothing here decides
 * what may be attached.
 *
 * ## Taken with the camera the app already carries
 *
 * `expo-camera` (the selfie and the door scanner use it) takes the picture with
 * `exif: false`, so nothing about the device or the place travels with it; the
 * API strips metadata again and re-encodes regardless (`MED-*`). A photo from
 * the library would need a native module this app does not carry — that is the
 * web's, where a file picker is free.
 *
 * ## A covered photo stays covered
 *
 * The pipeline may flag a photo sensitive; its thumbnail is then not drawn at
 * all (P85f: a cover is not a blur), and an unknown flag reads as covered.
 * Photos are fixed once the request is sent — a business has already seen them.
 */

import { useRef, useState } from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { serviceProjectRewriteOf, type ServiceProject } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { uploadMedia } from '@/lib/api/media';
import { refusalOf } from '@/lib/api/refusal';
import { updateProject, type ProjectPhoto } from '@/lib/api/services';
import { serviceRefusalSentence } from '@/lib/services-copy';

/** The project's own limit (`ServiceProjectWriteSchema`'s `photoMediaIds.max(20)`). */
export const PHOTOS_MAX = 20;

export function ProjectPhotos({
  project,
  photos,
  editable,
  onChanged,
}: {
  readonly project: ServiceProject;
  readonly photos: readonly ProjectPhoto[];
  readonly editable: boolean;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [phase, setPhase] = useState<'idle' | 'camera' | 'preview' | 'sending'>('idle');
  const [photo, setPhoto] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const attached = project.photoMediaIds;
  const shown = photos.filter((item) => attached.includes(item.id));
  const full = attached.length >= PHOTOS_MAX;

  const open = async (): Promise<void> => {
    setProblem(null);
    const granted = permission?.granted === true || (await requestPermission()).granted;
    if (!granted) {
      setProblem('The camera could not be used. Allow it in your phone’s settings.');
      return;
    }
    setPhase('camera');
  };

  const capture = async (): Promise<void> => {
    try {
      // `exif: false`: nothing about the device or the place travels with it.
      const picture = await camera.current?.takePictureAsync({ quality: 0.8, exif: false });
      if (picture === undefined) return;
      setPhoto(picture.uri);
      setPhase('preview');
    } catch {
      setProblem('The picture could not be taken.');
      setPhase('idle');
    }
  };

  const rewrite = async (ids: readonly string[]): Promise<void> => {
    await updateProject(project.id, serviceProjectRewriteOf(project, ids));
  };

  const attach = async (): Promise<void> => {
    if (photo === null) return;
    setPhase('sending');
    setProblem(null);
    try {
      const media = await uploadMedia({
        uri: photo,
        ownerType: 'service_project',
        ownerId: project.id,
      });
      await rewrite([...attached, media.id]);
      setPhoto(null);
      setPhase('idle');
      onChanged();
    } catch (caught) {
      const refusal = refusalOf(caught, 'That photo could not be uploaded.');
      setProblem(serviceRefusalSentence(refusal.code, refusal.message));
      setPhase('preview');
    }
  };

  const remove = async (mediaId: string): Promise<void> => {
    setProblem(null);
    try {
      await rewrite(attached.filter((id) => id !== mediaId));
      onChanged();
    } catch (caught) {
      const refusal = refusalOf(caught, 'The photos could not be saved.');
      setProblem(serviceRefusalSentence(refusal.code, refusal.message));
    }
  };

  const muted = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <View style={{ gap: theme.space[2] }} testID="project-photos">
      <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Photos</Text>
      {attached.length === 0 ? (
        <Text style={muted} testID="project-photos-none">
          No photos yet.
        </Text>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          {attached.map((mediaId) => {
            const item = shown.find((candidate) => candidate.id === mediaId);
            return (
              <View key={mediaId} style={{ gap: theme.space[1] }} testID="project-photo">
                {item?.url === undefined || item.sensitive ? (
                  <View
                    style={{
                      width: 96,
                      height: 96,
                      borderRadius: theme.radius.card,
                      backgroundColor: theme.colors.surfaceMuted,
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: theme.space[1],
                    }}
                  >
                    <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                      {item?.sensitive === true ? 'Covered — flagged as sensitive' : 'Processing…'}
                    </Text>
                  </View>
                ) : (
                  <Image
                    source={{ uri: item.url }}
                    style={{ width: 96, height: 96, borderRadius: theme.radius.card }}
                    accessibilityLabel="A photo of the job"
                  />
                )}
                {editable ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Remove this photo"
                    onPress={() => void remove(mediaId)}
                    testID="project-photo-remove"
                  >
                    <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>
                      Remove
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </View>
      )}

      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...theme.type.caption, color: theme.colors.danger }}
          testID="project-photos-problem"
        >
          {problem}
        </Text>
      )}

      {!editable ? (
        attached.length === 0 ? null : (
          <Text style={muted}>Photos are fixed once the request is sent.</Text>
        )
      ) : phase === 'camera' ? (
        <View style={{ gap: theme.space[2] }}>
          <CameraView
            ref={camera}
            facing="back"
            mode="picture"
            style={{ width: '100%', aspectRatio: 3 / 4, borderRadius: theme.radius.card }}
            testID="project-camera"
          />
          <Button onPress={() => void capture()} testID="project-photo-capture">
            Take photo
          </Button>
          <Button variant="ghost" onPress={() => setPhase('idle')}>
            Cancel
          </Button>
        </View>
      ) : phase === 'preview' || phase === 'sending' ? (
        <View style={{ gap: theme.space[2] }}>
          {photo === null ? null : (
            <Image
              source={{ uri: photo }}
              style={{ width: '100%', aspectRatio: 3 / 4, borderRadius: theme.radius.card }}
              accessibilityLabel="The photo you took"
            />
          )}
          <Button
            loading={phase === 'sending'}
            onPress={() => void attach()}
            testID="project-photo-attach"
          >
            Add this photo
          </Button>
          <Button variant="ghost" disabled={phase === 'sending'} onPress={() => void open()}>
            Take it again
          </Button>
        </View>
      ) : (
        <View style={{ gap: theme.space[1] }}>
          <Button
            variant="secondary"
            disabled={full}
            onPress={() => void open()}
            testID="project-photo-open"
          >
            Take a photo
          </Button>
          <Text style={muted}>
            {full
              ? `A request holds at most ${String(PHOTOS_MAX)} photos.`
              : `Photos of the job, up to ${String(PHOTOS_MAX)}. Only you and the businesses you send it to can see them.`}
          </Text>
        </View>
      )}
    </View>
  );
}
