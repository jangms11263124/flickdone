-- mesh_analyses 벽 두께 컬럼 이름을 설계서와 같게 (drizzle snake_case가 p_01로 바꾼 것을 바로잡음)
ALTER TABLE "mesh_analyses" RENAME COLUMN "wall_thickness_p_01_mm" TO "wall_thickness_p01_mm";
